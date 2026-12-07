import { McpServer } from "@modelcontextprotocol/server";
import { NodeStreamableHTTPServerTransport } from "@modelcontextprotocol/node";
import { z } from "zod";
import { StoreError } from "../app-store.mjs";
import { adminStore } from "../admin-store.mjs";
import { clientIp, createRateLimiter, json, withSecurityHeaders } from "../http.mjs";
import { allows, roleFor } from "../roles.mjs";
import { authenticate } from "./auth.mjs";
import { issuer } from "./config.mjs";
import { adminTools } from "./tools/admin.mjs";
import { reviewTools } from "./tools/review.mjs";
import { extraTools } from "./tools/extra.mjs";
import { challengeTools } from "./tools/challenges.mjs";
import { trafficTools } from "./tools/traffic.mjs";
import { moderationTools } from "./tools/moderation.mjs";

const MAX_BODY = 1024 * 1024;
const MAX_LOG_STRING = 160;
const ipLimit = createRateLimiter({ limit: 600, windowMs: 60_000 });
const readLimit = createRateLimiter({ limit: 120, windowMs: 60_000 });
const writeLimit = createRateLimiter({ limit: 30, windowMs: 60_000 });
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, mcp-protocol-version, mcp-session-id",
  "access-control-expose-headers": "www-authenticate",
  "access-control-max-age": "86400",
};

const whoami = {
  name: "whoami",
  title: "Who am I",
  description: "Your name, Slack ID and role on tty, this connection's scopes and token name, and the tools available to you. Read only.",
  minRole: "reviewer",
  write: false,
  input: {},
};

export const allTools = [whoami, ...reviewTools, ...adminTools, ...extraTools(), ...challengeTools(), ...trafficTools(), ...moderationTools()];

const HIDDEN_KEYS = new Set(["fulfilmentNote", "payload"]);

function redact(value) {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === "object" && !(value instanceof Date)) {
    return Object.fromEntries(Object.entries(value).filter(([key]) => !HIDDEN_KEYS.has(key)).map(([key, inner]) => [key, redact(inner)]));
  }
  return value;
}

const textOf = (value) => JSON.stringify(value);
const result = (value) => {
  const safe = redact(JSON.parse(textOf(value)));
  return { content: [{ type: "text", text: textOf(safe) }], structuredContent: safe };
};
const failure = (message) => ({ isError: true, content: [{ type: "text", text: message }] });

function summarise(args) {
  const out = {};
  for (const [key, value] of Object.entries(args ?? {})) {
    out[key] = typeof value === "string" ? value.slice(0, MAX_LOG_STRING) : Array.isArray(value) || (value && typeof value === "object") ? textOf(value).slice(0, MAX_LOG_STRING) : value;
  }
  return out;
}

export function toolsFor(actor) {
  return allTools.filter((tool) => allows(actor.role, tool.minRole) && (!tool.write || actor.scopes.includes("tty:write")));
}

async function audit(actor, tool, args, outcome) {
  await adminStore.log({ slackId: actor.slackId, name: actor.name }, `mcp.${tool.name}`, tool.target?.(args) ?? "mcp", tool.userOf?.(args) ?? null, {
    via: "mcp",
    token: actor.tokenName,
    ...outcome,
    args: summarise(args),
  });
}

async function invoke(tool, actor, args, ctx) {
  const role = await roleFor(actor.slackId);
  if (!allows(role, tool.minRole)) return failure("your role doesn't allow this tool");
  if (tool.write && !actor.scopes.includes("tty:write")) return failure("this connection is read only");
  const limit = tool.write ? writeLimit : readLimit;
  if (!limit(`${actor.tokenId}`)) return failure("rate limit reached, wait a minute and try again");
  const current = { ...actor, role };
  if (tool.sensitive) {
    try {
      await audit(actor, tool, args, { ok: true, sensitive: true });
    } catch (err) {
      console.error("mcp audit failed:", err?.message ?? err);
      return failure("couldn't record this access in the activity log, so it was not performed");
    }
  }
  let outcome = { ok: true };
  let response;
  try {
    response = result(await tool.run(current, args, ctx));
  } catch (err) {
    if (err instanceof StoreError || (err?.status === 400 && err?.message) || err?.name === "RateError") {
      outcome = { ok: false, error: String(err.message).slice(0, 300) };
      response = failure(err.message);
    } else if (/DATABASE_URL/.test(err?.message ?? "")) {
      outcome = { ok: false, error: "database not configured" };
      response = failure("the database isn't set up on this server");
    } else {
      console.error(`mcp tool ${tool.name} failed:`, err);
      outcome = { ok: false, error: "internal error" };
      response = failure("something went wrong");
    }
  }
  if (!tool.sensitive) {
    try {
      await audit(actor, tool, args, outcome);
    } catch (err) {
      console.error("mcp audit failed:", err?.message ?? err);
    }
  }
  return response;
}

export function buildServer(actor, ctx) {
  const server = new McpServer({ name: "tty-admin", version: "1.0.0" });
  const tools = toolsFor(actor);
  for (const tool of tools) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: z.object(tool.input),
        annotations: { readOnlyHint: !tool.write, destructiveHint: false, openWorldHint: false },
      },
      tool.name === "whoami"
        ? async () => result({ name: actor.name, slackId: actor.slackId, role: actor.role, scopes: actor.scopes, token: actor.tokenName, tools: tools.map((t) => t.name) })
        : (args) => invoke(tool, actor, args, ctx),
    );
  }
  return server;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new StoreError(413, "request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

export async function mcpEndpoint(req, res) {
  for (const [name, value] of Object.entries(withSecurityHeaders({ "cache-control": "no-store", ...CORS }))) res.setHeader(name, value);
  if (req.method === "OPTIONS") {
    res.writeHead(204).end();
    return;
  }
  if (req.method !== "POST") return json(res, 405, { error: "use POST" }, { allow: "POST, OPTIONS", ...CORS });
  if (!ipLimit(clientIp(req))) return json(res, 429, { error: "too many requests" }, { "retry-after": "60", ...CORS });

  let auth;
  try {
    auth = await authenticate(req);
  } catch (err) {
    console.error("mcp auth failed:", err?.message ?? err);
    return json(res, 503, { error: "authentication is unavailable" }, CORS);
  }
  if (!auth.actor) return json(res, auth.status, auth.body, { ...auth.headers, ...CORS });

  let body;
  try {
    body = JSON.parse(await readBody(req));
  } catch (err) {
    return json(res, err instanceof StoreError ? err.status : 400, { jsonrpc: "2.0", error: { code: -32700, message: "invalid JSON body" }, id: null }, CORS);
  }

  const server = buildServer(auth.actor, { appUrl: process.env.APP_URL || issuer(req) });
  const transport = new NodeStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on("close", () => {
    transport.close().catch(() => {});
    server.close().catch(() => {});
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, body);
}

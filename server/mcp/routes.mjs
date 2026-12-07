import { StoreError } from "../app-store.mjs";
import { allows, roleFor } from "../roles.mjs";
import { createRateLimiter, json, sameOrigin } from "../http.mjs";
import { getSession, staffSessionProblem } from "../session.mjs";
import { oauthRoutes } from "./oauth.mjs";
import { mcpEndpoint } from "./server.mjs";
import { createPersonalToken, listTokens, revokeToken } from "./tokens.mjs";

const limit = createRateLimiter({ limit: 30, windowMs: 60_000 });

function readJson(req) {
  return new Promise((resolve, reject) => {
    if (!String(req.headers["content-type"] ?? "").startsWith("application/json")) return reject(new StoreError(400, "expected a JSON body"));
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > 4096) {
        reject(new StoreError(413, "request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
        resolve(value);
      } catch {
        reject(new StoreError(400, "invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

function tokenEndpoint(handlers) {
  return async (req, res, url) => {
    const user = getSession(req);
    if (!user) return json(res, 401, { error: "log in first" });
    try {
      const role = await roleFor(user.slackId);
      if (!allows(role, "reviewer")) return json(res, 404, { error: "not found" });
      const handler = handlers[req.method];
      if (!handler) return json(res, 405, { error: "method not allowed" });
      if (req.method !== "GET" && !sameOrigin(req)) return json(res, 403, { error: "forbidden" });
      if (!limit(user.slackId)) return json(res, 429, { error: "too many requests, slow down" }, { "retry-after": "60" });
      return json(res, 200, await handler({ slackId: user.slackId, role }, req, url));
    } catch (err) {
      if (err instanceof StoreError) return json(res, err.status, { error: err.message });
      console.error("mcp token api failed:", err);
      return json(res, 500, { error: "something went wrong" });
    }
  };
}

export const mcpRoutes = {
  "/mcp": (req, res) => mcpEndpoint(req, res),
  ...oauthRoutes,
  "/api/mcp/tokens": tokenEndpoint({
    GET: async (user, _req, url) => ({ tokens: await listTokens({ slackId: user.slackId, all: user.role === "admin" && url.searchParams.get("all") === "1" }) }),
    POST: async (user, req) => {
      const sessionProblem = staffSessionProblem(getSession(req));
      if (sessionProblem) throw new StoreError(sessionProblem.status, sessionProblem.message);
      const body = await readJson(req);
      if (Array.isArray(body.scopes) && body.scopes.includes("tty:sensitive") && user.role !== "admin") throw new StoreError(403, "only admins can create a token with sensitive access");
      const { token, record } = await createPersonalToken(user.slackId, body);
      return { token, record };
    },
  }),
  "/api/mcp/tokens/revoke": tokenEndpoint({
    POST: async (user, req) => {
      const body = await readJson(req);
      return { revoked: await revokeToken(body.id, { slackId: user.slackId, any: user.role === "admin" }) };
    },
  }),
};

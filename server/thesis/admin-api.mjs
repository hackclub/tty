import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { StoreError } from "../app-store.mjs";
import { adminStore } from "../admin-store.mjs";
import { clientIp, createRateLimiter, json, rateKey, send } from "../http.mjs";
import { beginIdempotent, dropIdempotent, finishIdempotent, recordNonce } from "./admin-db.mjs";
import { ApiError, LIST_QUERY, decodeCursor, forbidden, invalid, parseFields, queryObject } from "./fields.mjs";
import { openText, sealText } from "../sealed.mjs";
import { hash16 } from "./shape.mjs";
import { IDEMPOTENCY_KEY, bodyHash, parseSecrets, readSigningHeaders, signatureMatches, timestampFresh } from "./signing.mjs";

export const THESIS_PREFIX = "/api/thesis/v1";
export const MAX_BODY = 256 * 1024;
const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const CONTRACT_MODULES = new Set([
  "overview", "users", "projects", "submissions", "shop", "orders", "grants", "budget", "activity", "team", "settings",
  "referrals", "challenges", "analytics", "unified", "mcp_tokens", "journals", "passports", "organizers", "raffle", "home",
  "messaging", "operations", "sessions",
]);
const MODULE_ORDER = ["overview", "users", "projects", "shop", "orders", "referrals", "challenges", "analytics", "unified", "activity", "team", "settings", "mcp_tokens"];
const keyLimit = createRateLimiter({ limit: 600, windowMs: 60_000 });
const addressLimit = createRateLimiter({ limit: 1200, windowMs: 60_000 });

export const isThesisPath = (pathname) => pathname === THESIS_PREFIX || pathname.startsWith(`${THESIS_PREFIX}/`);

function compile(route) {
  const names = [];
  const source = route.pattern
    .split("/")
    .map((part) => {
      if (!part.startsWith(":")) return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      names.push(part.slice(1));
      return "([^/]+)";
    })
    .join("/");
  return { ...route, names, regex: new RegExp(`^${source}$`) };
}

let registry = null;

export function loadRegistry() {
  registry ??= (async () => {
    const dir = fileURLToPath(new URL("./modules/", import.meta.url));
    const routes = [];
    const meta = new Map();
    for (const file of readdirSync(dir).filter((name) => name.endsWith(".mjs")).sort()) {
      const mod = await import(pathToFileURL(`${dir}${file}`).href);
      for (const route of mod.default ?? []) routes.push(compile(route));
      for (const [key, value] of Object.entries(mod.meta ?? {})) meta.set(key, { ...meta.get(key), ...value });
    }
    return { routes, meta };
  })();
  return registry;
}

export async function declaredModules() {
  const { routes, meta } = await loadRegistry();
  const byKey = new Map();
  for (const route of routes) {
    if (route.module === "capabilities") continue;
    const entry = byKey.get(route.module) ?? { key: route.module, actions: [] };
    if (!entry.actions.includes(route.action)) entry.actions.push(route.action);
    if (route.superadmin) entry.superadmin = [...new Set([...(entry.superadmin ?? []), route.action])];
    byKey.set(route.module, entry);
  }
  const rank = (key) => (MODULE_ORDER.includes(key) ? MODULE_ORDER.indexOf(key) : MODULE_ORDER.length);
  return [...byKey.values()]
    .sort((a, b) => rank(a.key) - rank(b.key) || a.key.localeCompare(b.key))
    .map((entry) => {
      const extra = meta.get(entry.key) ?? {};
      const actions = extra.actionOrder ? [...extra.actionOrder.filter((a) => entry.actions.includes(a)), ...entry.actions.filter((a) => !extra.actionOrder.includes(a))] : entry.actions;
      return { key: entry.key, actions, ...(extra.statuses && { statuses: extra.statuses }), ...(entry.superadmin && { superadmin: entry.superadmin }) };
    });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers["content-length"]);
    if (declared > MAX_BODY) return reject(new ApiError(413, "invalid", "Request body is too large."));
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) return reject(new ApiError(413, "invalid", "Request body is too large."));
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

const STORE_CODES = { 400: "invalid", 403: "forbidden", 404: "not_found", 409: "conflict", 413: "invalid", 429: "rate_limited" };

export function toApiError(err) {
  if (err instanceof ApiError) return err;
  if (err instanceof StoreError && STORE_CODES[err.status]) return new ApiError(err.status === 413 ? 413 : err.status, STORE_CODES[err.status], err.message);
  console.error("thesis admin api failed:", err?.name, err?.code);
  return new ApiError(500, "internal", "Something went wrong on our side.");
}

const errorBody = (err) => ({ error: { code: err.code, message: err.message, ...(err.field && { field: err.field }) } });

function respondError(res, err, extra = {}) {
  const headers = err.code === "rate_limited" ? { "retry-after": "60", ...extra } : extra;
  return json(res, err.status, errorBody(err), headers);
}

function authenticate(req, rawPath, rawQuery, body, secrets) {
  const signed = readSigningHeaders(req.headers);
  if (!signed) throw new ApiError(401, "unauthorized", "Missing or malformed signing headers.");
  const secret = secrets.get(signed.keyId);
  if (!secret) throw new ApiError(401, "unauthorized", "Unknown key id.");
  if (!timestampFresh(signed.timestamp)) throw new ApiError(401, "stale_timestamp", "The request timestamp is outside the allowed window.");
  const request = { ...signed, method: req.method, path: rawPath, query: rawQuery, body };
  if (!signatureMatches(secret, request, signed.signature)) throw new ApiError(401, "bad_signature", "The signature does not match.");
  return signed;
}

function matchRoute(routes, method, path) {
  for (const route of routes) {
    if (route.method !== method) continue;
    const found = route.regex.exec(path);
    if (!found) continue;
    const params = {};
    for (let i = 0; i < route.names.length; i++) {
      try {
        params[route.names[i]] = decodeURIComponent(found[i + 1]);
      } catch {
        return null;
      }
    }
    return { route, params };
  }
  return null;
}

function actorFor(signed) {
  const emailHash = hash16(signed.actor);
  return {
    slackId: signed.actorSlackId || `thesis:${emailHash}`,
    name: "Thesis",
    role: "admin",
    via: "thesis",
    emailHash,
    thesisSuperadmin: signed.role === "superadmin",
  };
}

function gate(route, signed) {
  if (signed.role === "reviewer" && !route.anyRole) throw forbidden("Reviewers cannot use admin modules.");
  if (signed.role === "system" && route.method !== "GET") throw forbidden("The system role can only read.");
  if (signed.role === "system" && route.noSystem) throw forbidden("The system role cannot read this.");
  if (route.superadmin && signed.role !== "superadmin") throw forbidden("Only a superadmin can do that.");
  if (route.needsPii && !signed.pii) throw forbidden("This needs a superadmin request that allows personal data.");
}

async function run(route, params, signed, url, rawBody, contentType) {
  const query = parseFields({ ...(route.list && LIST_QUERY), ...route.query }, queryObject(url.searchParams), "query");
  let body = {};
  if (route.method !== "GET") {
    if (rawBody.length) {
      if (!String(contentType).startsWith("application/json")) throw invalid("Send a JSON body.", "content-type");
      let parsed;
      try {
        parsed = JSON.parse(rawBody.toString("utf8"));
      } catch {
        throw invalid("The body is not valid JSON.");
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw invalid("The body must be a JSON object.");
      body = parsed;
    }
    body = parseFields(route.body ?? {}, body, "body");
  }
  const page = route.list ? { limit: query.limit, offset: decodeCursor(query.cursor) } : null;
  const ctx = {
    method: route.method,
    params,
    query,
    body,
    page,
    role: signed.role,
    pii: signed.role === "superadmin" && signed.pii,
    actor: actorFor(signed),
    keyId: signed.keyId,
    audit: null,
    modules: declaredModules,
  };
  const result = await route.handler(ctx);
  if (route.method !== "GET") {
    const target = ctx.audit?.target ?? `thesis:${route.module}`;
    await adminStore
      .log(ctx.actor, `thesis.${route.module}.${route.action}`, target, ctx.audit?.user ?? null, { via: "thesis", actor: ctx.actor.emailHash, key: signed.keyId, ...ctx.audit?.details })
      .catch((err) => console.error("thesis audit row failed:", err?.name, err?.code));
  }
  return result;
}

export async function thesisAdminHandler(req, res, url) {
  const secrets = parseSecrets();
  if (!secrets.size) return send(res, 404, "");
  if (!addressLimit(rateKey(clientIp(req)))) return respondError(res, new ApiError(429, "rate_limited", "Too many requests."));
  const rawPath = (req.url ?? "").split("?")[0];
  const rawQuery = url.search.replace(/^\?/, "");
  let signed;
  try {
    const early = readSigningHeaders(req.headers);
    if (!early) throw new ApiError(401, "unauthorized", "Missing or malformed signing headers.");
    if (!secrets.has(early.keyId)) throw new ApiError(401, "unauthorized", "Unknown key id.");
    if (!timestampFresh(early.timestamp)) throw new ApiError(401, "stale_timestamp", "The request timestamp is outside the allowed window.");
    const rawBody = await readBody(req);
    signed = authenticate(req, rawPath, rawQuery, rawBody, secrets);
    if (!(await recordNonce(signed.keyId, signed.nonce))) throw new ApiError(401, "replayed", "This nonce was already used.");
    if (signed.pii && signed.role !== "superadmin") throw forbidden("Only a superadmin may ask for personal data.");
    if (!keyLimit(signed.keyId)) throw new ApiError(429, "rate_limited", "Too many requests.");
    return await dispatch(req, res, url, rawBody, signed);
  } catch (err) {
    const api = toApiError(err);
    if (api.status === 413) res.setHeader("connection", "close");
    return respondError(res, api);
  }
}

function callerHash(signed) {
  return createHash("sha256").update(JSON.stringify([signed.actor, signed.actorSlackId, signed.role, signed.pii])).digest("hex");
}

async function dispatch(req, res, url, rawBody, signed) {
  const { routes } = await loadRegistry();
  const path = url.pathname.slice(THESIS_PREFIX.length) || "/";
  if (!METHODS.has(req.method)) throw new ApiError(404, "not_found", "No such route.");
  const found = matchRoute(routes, req.method, path);
  if (!found) {
    if (signed.role === "reviewer") throw forbidden("Reviewers cannot use admin modules.");
    const first = path.split("/")[1] ?? "";
    if (CONTRACT_MODULES.has(first)) throw new ApiError(422, "unsupported", "This module or action is not supported by this program.");
    throw new ApiError(404, "not_found", "No such route.");
  }
  const { route, params } = found;
  const contentType = req.headers["content-type"] ?? "";
  gate(route, signed);
  if (route.method === "GET") return json(res, 200, await run(route, params, signed, url, rawBody, contentType));
  if (!IDEMPOTENCY_KEY.test(signed.idempotencyKey)) throw invalid("Send an idempotency-key of 8 to 128 characters (letters, digits, _ and -).", "idempotency-key");
  const attempt = await beginIdempotent({ keyId: signed.keyId, key: signed.idempotencyKey, method: req.method, path: req.url.split("?")[0], bodySha: bodyHash(rawBody), caller: callerHash(signed) });
  if (attempt.state === "conflict") throw new ApiError(409, "idempotency_conflict", "That idempotency key was used for a different request.");
  if (attempt.state === "running") throw new ApiError(409, "in_progress", "That request is still running.");
  const replayContext = `thesis-replay:${signed.keyId}:${signed.idempotencyKey}`;
  if (attempt.state === "replay") {
    const kept = { ...attempt.response };
    for (const field of route.sealedReplay ?? []) {
      if (typeof kept[field] !== "string") continue;
      const opened = openText(kept[field], replayContext);
      if (opened === null) throw new ApiError(409, "conflict", "That answer can no longer be replayed. Send the request again with a new idempotency key.");
      kept[field] = opened;
    }
    return json(res, attempt.status, kept, { "idempotent-replayed": "true" });
  }
  let status = 200;
  let response;
  try {
    response = await run(route, params, signed, url, rawBody, contentType);
  } catch (err) {
    const api = toApiError(err);
    if (api.status >= 500) {
      await dropIdempotent(signed.keyId, signed.idempotencyKey).catch(() => {});
      throw api;
    }
    status = api.status;
    response = errorBody(api);
  }
  // personal data in a kept answer is sealed, so the replay table never holds it in the clear
  const stored = { ...response };
  for (const field of route.sealedReplay ?? []) if (typeof stored[field] === "string") stored[field] = sealText(stored[field], replayContext);
  await finishIdempotent(signed.keyId, signed.idempotencyKey, status, stored);
  return json(res, status, response, status === 429 ? { "retry-after": "60" } : {});
}

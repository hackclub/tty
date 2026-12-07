import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { sanitize } from "../../src/lib/chat-shared.mjs";
import { StoreError } from "../app-store.mjs";
import { clientIp, createRateLimiter, html, json, parseCookies, sameOrigin, send, serializeCookie } from "../http.mjs";
import { allows, roleFor } from "../roles.mjs";
import { getSession, staffSessionProblem } from "../session.mjs";
import { authorizationServerMetadata, parseScopes, protectedResourceMetadata, resourceUrl } from "./config.mjs";
import { findClient, issueOauthTokens, registerClient, revokeByValue, revokeFamily, rotateRefresh } from "./tokens.mjs";

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, mcp-protocol-version",
  "access-control-max-age": "86400",
};
const NO_STORE = { "cache-control": "no-store", pragma: "no-cache" };
const REQUEST_COOKIE = "tty_mcp_request";
const REQUEST_TTL_MS = 10 * 60_000;
const CODE_TTL_MS = 5 * 60_000;
const MAX_BODY = 16 * 1024;
const registerLimit = createRateLimiter({ limit: 20, windowMs: 60_000 });
const tokenLimit = createRateLimiter({ limit: 60, windowMs: 60_000 });
const authorizeLimit = createRateLimiter({ limit: 30, windowMs: 60_000 });
const requests = new Map();
const codes = new Map();
const usedCodes = new Map();
const USED_CODE_TTL_MS = 60 * 60_000;
const secure = process.env.NODE_ENV === "production";

class OAuthError extends Error {
  constructor(code, description, status = 400) {
    super(description);
    this.code = code;
    this.status = status;
  }
}

const escape = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function sweep(map) {
  const now = Date.now();
  for (const [key, entry] of map) if (entry.expires < now) map.delete(key);
  while (map.size > 5000) map.delete(map.keys().next().value);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new OAuthError("invalid_request", "request body too large", 413));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

async function readParams(req) {
  const type = String(req.headers["content-type"] ?? "");
  const raw = await readBody(req);
  if (type.startsWith("application/json")) {
    let value;
    try {
      value = JSON.parse(raw || "{}");
    } catch {
      throw new OAuthError("invalid_request", "invalid JSON body");
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new OAuthError("invalid_request", "expected a JSON object");
    return value;
  }
  if (type.startsWith("application/x-www-form-urlencoded")) return Object.fromEntries(new URLSearchParams(raw));
  throw new OAuthError("invalid_request", "expected a JSON or form body");
}

function corsJson(res, status, data, headers = {}) {
  return json(res, status, data, { ...CORS, ...NO_STORE, ...headers });
}

function oauthFailure(res, err) {
  if (err instanceof OAuthError) return corsJson(res, err.status, { error: err.code, error_description: err.message });
  if (err instanceof StoreError) return corsJson(res, err.status, { error: "invalid_request", error_description: err.message });
  console.error("mcp oauth failed:", err?.message ?? err);
  return corsJson(res, 500, { error: "server_error", error_description: "something went wrong" });
}

const methods = (allowed, handler) => (req, res, url) => {
  if (req.method === "OPTIONS") return send(res, 204, "", CORS);
  if (!allowed.includes(req.method)) return json(res, 405, { error: "method not allowed" }, { allow: allowed.join(", ") });
  return handler(req, res, url);
};

function redirectOk(uri) {
  let url;
  try {
    url = new URL(uri);
  } catch {
    return false;
  }
  if (url.username || url.password || url.hash || uri.length > 500) return false;
  if (url.protocol === "https:") return true;
  return url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
}

async function register(req, res) {
  if (!registerLimit(clientIp(req))) return corsJson(res, 429, { error: "slow_down", error_description: "too many registrations" }, { "retry-after": "60" });
  try {
    const body = await readParams(req);
    const uris = Array.isArray(body.redirect_uris) ? body.redirect_uris : [];
    if (!uris.length || uris.length > 10 || !uris.every((uri) => typeof uri === "string" && redirectOk(uri))) {
      throw new OAuthError("invalid_redirect_uri", "redirect_uris must be https URLs or http loopback URLs");
    }
    if (body.token_endpoint_auth_method && body.token_endpoint_auth_method !== "none") throw new OAuthError("invalid_client_metadata", "only public clients (token_endpoint_auth_method none) are supported");
    const name = sanitize(typeof body.client_name === "string" ? body.client_name : "").trim().slice(0, 60) || "MCP client";
    const client = await registerClient({ name, redirectUris: [...new Set(uris)] });
    return corsJson(res, 201, {
      client_id: client.clientId,
      client_name: client.name,
      redirect_uris: client.redirectUris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      client_id_issued_at: Math.floor(Date.now() / 1000),
    });
  } catch (err) {
    return oauthFailure(res, err);
  }
}

function redirectWith(res, redirectUri, params) {
  const target = new URL(redirectUri);
  for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== null) target.searchParams.set(key, value);
  return send(res, 302, "", { location: target.toString(), "cache-control": "no-store", "set-cookie": serializeCookie(REQUEST_COOKIE, "", { path: "/oauth", maxAge: 0 }) });
}

function errorPage(res, title, detail, status = 400) {
  return html(res, status, page(title, `<p>${escape(detail)}</p>`), { ...PAGE_HEADERS, "cache-control": "no-store" });
}

async function authorize(req, res, url) {
  if (!authorizeLimit(clientIp(req))) return errorPage(res, "too many attempts", "wait a minute and try again.", 429);
  const q = url.searchParams;
  const client = await findClient(q.get("client_id") ?? "");
  if (!client) return errorPage(res, "unknown client", "this application isn't registered with tty.");
  const redirectUri = q.get("redirect_uri") ?? "";
  if (!client.redirectUris.includes(redirectUri)) return errorPage(res, "bad redirect", "the redirect address doesn't match the registered one.");
  const state = q.get("state");
  const fail = (error, description) => redirectWith(res, redirectUri, { error, error_description: description, state });
  if (q.get("response_type") !== "code") return fail("unsupported_response_type", "only the code flow is supported");
  const challenge = q.get("code_challenge") ?? "";
  if (q.get("code_challenge_method") !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) return fail("invalid_request", "PKCE with S256 is required");
  const resource = q.get("resource");
  if (resource && resource.replace(/\/+$/, "") !== resourceUrl(req)) return fail("invalid_target", "unknown resource");
  const id = randomBytes(24).toString("base64url");
  sweep(requests);
  requests.set(id, { client, redirectUri, state, challenge, scopes: parseScopes(q.get("scope")), expires: Date.now() + REQUEST_TTL_MS });
  return send(res, 302, "", {
    location: "/oauth/continue",
    "cache-control": "no-store",
    "set-cookie": serializeCookie(REQUEST_COOKIE, id, { httpOnly: true, sameSite: "Lax", secure, path: "/oauth", maxAge: REQUEST_TTL_MS / 1000 }),
  });
}

const STYLE = `*,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
html{background:#000;color-scheme:dark}
body{min-height:100dvh;padding:8px;display:grid;background:#000;color:#eeedf2;font:400 16px/1.55 ui-sans-serif,system-ui,sans-serif}
main{display:grid;place-items:center;border-radius:18px;background:#161617;padding:40px 24px}
.card{width:100%;max-width:460px}
h1{font-size:30px;line-height:1.1;font-weight:600;letter-spacing:-.03em;margin-bottom:14px}
p,li{color:#a3a2ab;text-wrap:pretty}
p{margin-bottom:12px}
ul{margin:0 0 16px 20px}
b,code{color:#eeedf2}
label{display:flex;gap:10px;align-items:flex-start;margin:0 0 10px;color:#eeedf2}
.row{display:flex;gap:10px;margin-top:22px}
button{height:46px;padding:0 22px;border-radius:999px;border:1px solid #2e2e33;background:#232326;color:#eeedf2;font-family:inherit;font-size:15px;font-weight:600;cursor:pointer}
button.go{background:#eeedf2;color:#141416;border-color:#eeedf2}
:focus-visible{outline:2px solid #eeedf2;outline-offset:3px}`;

const PAGE_HEADERS = {
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
};

const page = (title, body) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>tty: ${escape(title)}</title><style>${STYLE}</style></head>
<body><main><div class="card"><h1>${escape(title)}</h1>${body}</div></main></body></html>`;

function pendingRequest(req) {
  const id = parseCookies(req.headers.cookie).get(REQUEST_COOKIE) ?? "";
  const entry = requests.get(id);
  if (!entry || entry.expires < Date.now()) return { id, entry: null };
  return { id, entry };
}

async function consent(req, res) {
  const { id, entry } = pendingRequest(req);
  if (!entry) return errorPage(res, "request expired", "start the connection again from your MCP client.");
  const user = getSession(req);
  if (user && staffSessionProblem(user)?.status === 503) return errorPage(res, "try again in a moment", "tty can't check your session right now. reload this page in a few seconds.", 503);
  if (!user || staffSessionProblem(user)) {
    return send(res, 302, "", { location: "/api/auth/login?next=/oauth/continue", "cache-control": "no-store" });
  }
  const role = await roleFor(user.slackId);
  if (!allows(role, "reviewer")) return errorPage(res, "no access", "this account has no reviewer or admin role on tty, so it can't connect an MCP client.", 403);

  if (req.method === "POST") {
    if (!sameOrigin(req)) return errorPage(res, "forbidden", "this request didn't come from tty.", 403);
    const form = await readParams(req).catch(() => null);
    if (!form || form.request !== id) return errorPage(res, "request expired", "start the connection again from your MCP client.");
    requests.delete(id);
    if (form.decision !== "approve") return redirectWith(res, entry.redirectUri, { error: "access_denied", error_description: "the user denied access", state: entry.state });
    const scopes = ["tty:read"];
    if (form.access === "write" && entry.scopes.includes("tty:write")) scopes.push("tty:write");
    if (form.sensitive === "yes" && entry.scopes.includes("tty:sensitive") && role === "admin") scopes.push("tty:sensitive");
    const code = randomBytes(32).toString("base64url");
    sweep(codes);
    codes.set(code, { ...entry, slackId: user.slackId, scopes, expires: Date.now() + CODE_TTL_MS });
    return redirectWith(res, entry.redirectUri, { code, state: entry.state });
  }

  const offersWrite = entry.scopes.includes("tty:write");
  const offersSensitive = role === "admin" && entry.scopes.includes("tty:sensitive");
  const registered = entry.client.createdAt ? new Date(entry.client.createdAt).toISOString().replace("T", " ").slice(0, 16) + " UTC" : "unknown";
  const body = `<p><b>Unverified app.</b> Anyone can register an app with any name. Only continue if you started this connection yourself just now.</p>
<p><b>${escape(entry.client.name)}</b> wants to act as <b>${escape(user.name)}</b> on tty with the <b>${escape(role)}</b> role.</p>
<p>Registered: <code>${escape(registered)}</code><br>It will send results to the full address <code>${escape(entry.redirectUri)}</code></p>
<p>It can:</p>
<ul><li>read ${role === "admin" ? "users, projects, orders, referrals, analytics and the activity log" : "the review queue and project details"}</li><li>never read legal names, emails, phone numbers, addresses or birthdays unless you allow sensitive access below</li></ul>
<form method="post" action="/oauth/continue">
<input type="hidden" name="request" value="${escape(id)}">
<label><input type="radio" name="access" value="read" checked> read only</label>
${offersWrite ? '<label><input type="radio" name="access" value="write"> read and make changes (reviews, orders, rates, roles), logged in the activity log</label>' : ""}
${offersSensitive ? '<label><input type="checkbox" name="sensitive" value="yes"> also allow sensitive access: shipping details of one order at a time and fulfilment notes, every use logged</label>' : ""}
<div class="row"><button class="go" name="decision" value="approve">Allow</button><button name="decision" value="deny">Cancel</button></div>
</form>`;
  return html(res, 200, page("Connect to tty", body), { ...PAGE_HEADERS, "cache-control": "no-store" });
}

function verifyPkce(verifier, challenge) {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false;
  const expected = createHash("sha256").update(verifier).digest("base64url");
  const a = Buffer.from(expected);
  const b = Buffer.from(challenge);
  return a.length === b.length && timingSafeEqual(a, b);
}

function tokenBody(tokens) {
  return { access_token: tokens.accessToken, token_type: "Bearer", expires_in: tokens.expiresIn, refresh_token: tokens.refreshToken, scope: tokens.scopes.join(" ") };
}

async function token(req, res) {
  if (!tokenLimit(clientIp(req))) return corsJson(res, 429, { error: "slow_down", error_description: "too many requests" }, { "retry-after": "60" });
  try {
    const p = await readParams(req);
    const client = await findClient(p.client_id);
    if (!client) throw new OAuthError("invalid_client", "unknown client", 401);
    if (p.resource && String(p.resource).replace(/\/+$/, "") !== resourceUrl(req)) throw new OAuthError("invalid_target", "unknown resource");

    if (p.grant_type === "authorization_code") {
      const codeValue = String(p.code ?? "");
      const entry = codes.get(codeValue);
      codes.delete(codeValue);
      const earlier = usedCodes.get(codeValue);
      if (!entry && earlier && earlier.clientId === client.clientId) {
        await earlier.issued.catch(() => {});
        await revokeFamily(earlier.family);
        throw new OAuthError("invalid_grant", "the code was already used, the tokens issued from it were revoked");
      }
      if (!entry || entry.expires < Date.now() || entry.client.clientId !== client.clientId) throw new OAuthError("invalid_grant", "the code is invalid or expired");
      if (p.redirect_uri !== entry.redirectUri) throw new OAuthError("invalid_grant", "redirect_uri doesn't match");
      if (!verifyPkce(String(p.code_verifier ?? ""), entry.challenge)) throw new OAuthError("invalid_grant", "PKCE verification failed");
      const family = randomBytes(12).toString("hex");
      let settle;
      const issued = new Promise((resolve, reject) => {
        settle = { resolve, reject };
      });
      issued.catch(() => {});
      sweep(usedCodes);
      usedCodes.set(codeValue, { clientId: client.clientId, family, issued, expires: Date.now() + USED_CODE_TTL_MS });
      try {
        const role = await roleFor(entry.slackId);
        if (!allows(role, "reviewer")) throw new OAuthError("invalid_grant", "this account no longer has access");
        settle.resolve(await issueOauthTokens({ slackId: entry.slackId, client, scopes: entry.scopes, family }));
      } catch (err) {
        settle.reject(err);
      }
      return corsJson(res, 200, tokenBody(await issued));
    }

    if (p.grant_type === "refresh_token") {
      const old = await rotateRefresh(String(p.refresh_token ?? ""), client.clientId);
      if (!old) throw new OAuthError("invalid_grant", "the refresh token is invalid, expired or already used");
      const role = await roleFor(old.slackId);
      if (!allows(role, "reviewer")) throw new OAuthError("invalid_grant", "this account no longer has access");
      return corsJson(res, 200, tokenBody(await issueOauthTokens({ slackId: old.slackId, client, scopes: old.scopes, family: old.family, familyStartedAt: old.familyStartedAt })));
    }
    throw new OAuthError("unsupported_grant_type", "use authorization_code or refresh_token");
  } catch (err) {
    return oauthFailure(res, err);
  }
}

async function revoke(req, res) {
  if (!tokenLimit(clientIp(req))) return corsJson(res, 429, { error: "slow_down", error_description: "too many requests" }, { "retry-after": "60" });
  try {
    const p = await readParams(req);
    const client = await findClient(p.client_id);
    if (!client) throw new OAuthError("invalid_client", "unknown client", 401);
    if (typeof p.token === "string" && p.token.length < 200) await revokeByValue(p.token, client.clientId);
    return send(res, 200, "", { ...CORS, ...NO_STORE });
  } catch (err) {
    return oauthFailure(res, err);
  }
}

const metadata = (build) => methods(["GET"], (req, res) => corsJson(res, 200, build(req), { "cache-control": "public, max-age=300" }));

export const oauthRoutes = {
  "/.well-known/oauth-authorization-server": metadata(authorizationServerMetadata),
  "/.well-known/oauth-authorization-server/mcp": metadata(authorizationServerMetadata),
  "/.well-known/oauth-protected-resource": metadata(protectedResourceMetadata),
  "/.well-known/oauth-protected-resource/mcp": metadata(protectedResourceMetadata),
  "/oauth/register": methods(["POST"], register),
  "/oauth/authorize": methods(["GET"], (req, res, url) => authorize(req, res, url).catch((err) => oauthFailure(res, err))),
  "/oauth/continue": methods(["GET", "POST"], (req, res) => consent(req, res).catch((err) => (err instanceof OAuthError ? errorPage(res, "bad request", err.message, err.status) : Promise.reject(err)))),
  "/oauth/token": methods(["POST"], token),
  "/oauth/revoke": methods(["POST"], revoke),
};


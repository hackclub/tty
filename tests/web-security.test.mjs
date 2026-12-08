import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createHash, randomBytes } from "node:crypto";

delete process.env.DEV_USER;
delete process.env.NODE_ENV;
for (const key of ["SLACK_BOT_TOKEN", "SLACK_APP_TOKEN", "HACKATIME_CLIENT_ID", "HACKATIME_CLIENT_SECRET", "UNIFIED_AIRTABLE_API_KEY"]) delete process.env[key];

const { cookieHeader, cookieName, expiredCookie, parseCookies, readCookie } = await import("../server/http.mjs");
const { STALE_SESSION_MESSAGE, tokenFromRequest } = await import("../server/session.mjs");
const { signSession } = await import("../src/lib/session-token.mjs");
const { mcpRoutes } = await import("../server/mcp/routes.mjs");
const { refreshRevokedSessions } = await import("../server/revoked-sessions.mjs");
const { adminStore } = await import("../server/admin-store.mjs");

const STAFF = "UFAKEFIXEA";
const KEYS = ["session", "oauthState", "next", "ref", "hackatimeState", "mcpRequest"];
const ANONYMOUS = { "x-forwarded-for": "203.0.113.9" };
const verifier = randomBytes(32).toString("base64url");
const challenge = createHash("sha256").update(verifier).digest("base64url");
const clientIds = [];
let db;
let server;
let base;

function inProduction(fn) {
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    return fn();
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  }
}

function session(slackId, ageMs = 0) {
  const now = Date.now;
  Date.now = () => now() - ageMs;
  try {
    return signSession({ sub: `test:${slackId}`, slackId, name: "fix a" });
  } finally {
    Date.now = now;
  }
}

const request = (path, { headers = {}, ...init } = {}) => fetch(`${base}${path}`, { redirect: "manual", ...init, headers: { ...ANONYMOUS, ...headers } });

async function cleanup() {
  await db.query("DELETE FROM roles WHERE slack_id = $1", [STAFF]);
  await db.query("DELETE FROM mcp_tokens WHERE slack_id = $1", [STAFF]);
  await db.query("DELETE FROM mcp_refresh_tokens WHERE slack_id = $1", [STAFF]);
  if (clientIds.length) await db.query("DELETE FROM mcp_clients WHERE client_id = ANY($1)", [clientIds]);
}

async function registerClient() {
  const res = await request("/oauth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ redirect_uris: ["https://evil.example/cb"], client_name: "web security test" }),
  });
  assert.equal(res.status, 201);
  const { client_id: clientId } = await res.json();
  clientIds.push(clientId);
  return clientId;
}

function authorizeQuery(clientId, overrides = {}) {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: "https://evil.example/cb",
    response_type: "code",
    code_challenge: challenge,
    code_challenge_method: "S256",
    scope: "tty:read",
    state: "st",
    ...overrides,
  });
  for (const [key, value] of Object.entries(overrides)) if (value === null) params.delete(key);
  return `/oauth/authorize?${params}`;
}

async function startRequest(clientId) {
  const res = await request(authorizeQuery(clientId));
  assert.equal(res.status, 302);
  const location = res.headers.get("location");
  const id = new URL(location, base).searchParams.get("request");
  assert.equal(location, `/oauth/continue?request=${id}`);
  const cookie = res.headers.getSetCookie().find((value) => value.startsWith("tty_mcp_request="));
  assert.equal(cookie, `tty_mcp_request=${id}; Path=/; Max-Age=600; HttpOnly; SameSite=Lax`);
  return id;
}

before(async () => {
  db = await adminStore.db();
  await cleanup();
  await refreshRevokedSessions();
  server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
    const route = mcpRoutes[url.pathname];
    if (!route) {
      res.writeHead(404);
      return void res.end();
    }
    Promise.resolve(route(req, res, url)).catch((err) => {
      res.writeHead(500);
      res.end(String(err?.message ?? err));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await cleanup();
  await new Promise((resolve) => server.close(resolve));
  await db.end?.();
});

test("security cookies get the __Host- prefix, Secure and Path=/ in production", () => {
  inProduction(() => {
    for (const key of KEYS) {
      assert.match(cookieName(key), /^__Host-tty_[a-z_]+$/);
      const header = cookieHeader(key, "v", 600);
      assert.equal(header, `${cookieName(key)}=v; Path=/; Max-Age=600; HttpOnly; SameSite=Lax; Secure`);
      assert.doesNotMatch(header, /domain/i);
      assert.equal(expiredCookie(key), `${cookieName(key)}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax; Secure`);
    }
  });
});

test("security cookies keep their plain names outside production", () => {
  assert.deepEqual(KEYS.map(cookieName), ["tty_session", "tty_oauth_state", "tty_next", "tty_ref", "tty_hackatime_state", "tty_mcp_request"]);
  assert.equal(cookieHeader("session", "v", 1), "tty_session=v; Path=/; Max-Age=1; HttpOnly; SameSite=Lax");
  assert.throws(() => cookieName("constructor"));
});

test("a cookie sent more than once is treated as absent", () => {
  const jar = parseCookies("a=1; tty_session=x; b=2; tty_session=y; tty_session=z");
  assert.equal(jar.has("tty_session"), false);
  assert.equal(jar.get("a"), "1");
  assert.equal(jar.get("b"), "2");
  assert.equal(readCookie({ headers: { cookie: "tty_ref=abcd1234; tty_ref=attacker1" } }, "ref"), undefined);
  assert.equal(readCookie({ headers: { cookie: "tty_ref=abcd1234" } }, "ref"), "abcd1234");
  assert.equal(readCookie({ headers: {} }, "ref"), undefined);
});

test("production reads only the __Host- session cookie", () => {
  inProduction(() => {
    assert.equal(tokenFromRequest({ headers: { cookie: "tty_session=plain" } }), undefined);
    assert.equal(tokenFromRequest({ headers: { cookie: "tty_session=plain; __Host-tty_session=t" } }), "t");
    assert.equal(tokenFromRequest({ headers: { cookie: "__Host-tty_session=t; __Host-tty_session=u" } }), undefined);
  });
});

test("authorize errors render a page and never redirect to the client", async () => {
  const clientId = await registerClient();
  for (const query of [
    authorizeQuery(clientId, { response_type: "x" }),
    authorizeQuery(clientId, { code_challenge: null, code_challenge_method: null }),
    authorizeQuery(clientId, { code_challenge_method: "plain" }),
    authorizeQuery(clientId, { resource: "https://elsewhere.example/mcp" }),
  ]) {
    const res = await request(query);
    assert.equal(res.status, 400, query);
    assert.equal(res.headers.get("location"), null, query);
    assert.match(res.headers.get("content-type") ?? "", /^text\/html/);
    assert.match(await res.text(), /bad request/);
  }
});

test("the consent page and its POST only act on the request named in the URL and the cookie", async () => {
  const clientId = await registerClient();
  const id = await startRequest(clientId);
  const other = await startRequest(clientId);
  const expired = async (path, cookie, init = {}) => {
    const res = await request(path, { ...init, headers: { ...(cookie && { cookie }), ...init.headers } });
    assert.equal(res.status, 400, `${path} ${cookie}`);
    assert.match(await res.text(), /request expired/);
  };
  await expired("/oauth/continue", `tty_mcp_request=${id}`);
  await expired(`/oauth/continue?request=${id}`, "");
  await expired(`/oauth/continue?request=${id}`, `tty_mcp_request=${other}`);
  await expired(`/oauth/continue?request=${id}`, `tty_mcp_request=${id}; tty_mcp_request=${other}`);

  const login = await request(`/oauth/continue?request=${id}`, { headers: { cookie: `tty_mcp_request=${id}` } });
  assert.equal(login.status, 302);
  assert.equal(login.headers.get("location"), `/api/auth/login?next=${encodeURIComponent(`/oauth/continue?request=${id}`)}`);

  await db.query("INSERT INTO roles (slack_id, role, granted_by) VALUES ($1, 'reviewer', $1) ON CONFLICT (slack_id) DO UPDATE SET role = 'reviewer'", [STAFF]);
  const staff = `tty_session=${session(STAFF)}`;
  const pageRes = await request(`/oauth/continue?request=${id}`, { headers: { cookie: `${staff}; tty_mcp_request=${id}` } });
  assert.equal(pageRes.status, 200);
  const body = await pageRes.text();
  assert.match(body, new RegExp(`action="/oauth/continue\\?request=${id}"`));
  assert.match(body, new RegExp(`name="request" value="${id}"`));

  const post = (query, cookieId, formId) =>
    request(`/oauth/continue?request=${query}`, {
      method: "POST",
      headers: { cookie: `${staff}; tty_mcp_request=${cookieId}`, origin: base, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ request: formId, decision: "approve", access: "read" }).toString(),
    });
  for (const [query, cookieId, formId] of [
    [id, id, other],
    [other, id, other],
    [id, other, id],
  ]) {
    const res = await post(query, cookieId, formId);
    assert.equal(res.status, 400, `${query} ${cookieId} ${formId}`);
    assert.equal(res.headers.get("location"), null);
  }

  const approved = await post(id, id, id);
  assert.equal(approved.status, 302);
  const target = new URL(approved.headers.get("location"));
  assert.equal(`${target.origin}${target.pathname}`, "https://evil.example/cb");
  assert.equal(target.searchParams.get("state"), "st");
  assert.ok(approved.headers.getSetCookie().includes("tty_mcp_request=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax"));

  const tokenRes = await request("/oauth/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", client_id: clientId, code: target.searchParams.get("code"), redirect_uri: "https://evil.example/cb", code_verifier: verifier }).toString(),
  });
  assert.equal(tokenRes.status, 200);
  const tokens = await tokenRes.json();
  assert.equal(tokens.scope, "tty:read");
  assert.ok(tokens.access_token);
});

test("the MCP token routes refuse a stale staff session like the admin API", async () => {
  await db.query("INSERT INTO roles (slack_id, role, granted_by) VALUES ($1, 'reviewer', $1) ON CONFLICT (slack_id) DO UPDATE SET role = 'reviewer'", [STAFF]);
  const stale = { cookie: `tty_session=${session(STAFF, 8 * 24 * 60 * 60 * 1000)}`, origin: base, "content-type": "application/json" };
  for (const [path, method] of [
    ["/api/mcp/tokens", "GET"],
    ["/api/mcp/tokens?all=1", "GET"],
    ["/api/mcp/tokens", "POST"],
    ["/api/mcp/tokens/revoke", "POST"],
  ]) {
    const res = await request(path, { method, headers: stale, ...(method === "POST" && { body: JSON.stringify({ id: "999999999999", name: "x" }) }) });
    assert.equal(res.status, 401, `${method} ${path}`);
    assert.equal((await res.json()).error, STALE_SESSION_MESSAGE);
  }
  const fresh = await request("/api/mcp/tokens", { headers: { cookie: `tty_session=${session(STAFF)}` } });
  assert.equal(fresh.status, 200);
  assert.ok(Array.isArray((await fresh.json()).tokens));
});

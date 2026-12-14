import "./_db-guard.mjs";
import { ensureSchema } from "./_schema.mjs";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";

delete process.env.DEV_USER;
delete process.env.NODE_ENV;

const ADMIN = "UFAKEOAUAD";
process.env.ADMIN_SLACK_IDS = ADMIN;
const OAUTH_MODULE = process.env.OAUTH_MODULE ?? "oauth.mjs";

const { signSession } = await import("../src/lib/session-token.mjs");
const { refreshRevokedSessions } = await import("../server/revoked-sessions.mjs");
const { adminStore } = await import("../server/admin-store.mjs");
await ensureSchema();
const store = await import("../server/mcp/oauth-store.mjs");
const { registerClient } = await import("../server/mcp/tokens.mjs");

const podA = await import(`../server/mcp/${OAUTH_MODULE}?pod=a`);
const podB = await import(`../server/mcp/${OAUTH_MODULE}?pod=b`);

const REDIRECT = "https://client.example/callback";
const session = `tty_session=${signSession({ sub: `test:${ADMIN}`, slackId: ADMIN, name: "oauth test" })}`;
const challengeFor = (verifier) => createHash("sha256").update(verifier).digest("base64url");

let db;
let client;
let servers = [];

function listen(routes) {
  return new Promise((resolve) => {
    const srv = createServer((req, res) => {
      const url = new URL(req.url, `http://${req.headers.host}`);
      const handler = routes[url.pathname];
      if (!handler) return res.writeHead(404).end();
      Promise.resolve(handler(req, res, url)).catch((err) => res.writeHead(500).end(String(err)));
    });
    srv.listen(0, "127.0.0.1", () => {
      servers.push(srv);
      resolve(`http://127.0.0.1:${srv.address().port}`);
    });
  });
}

let urlA;
let urlB;

before(async () => {
  db = await adminStore.db();
  await refreshRevokedSessions();
  urlA = await listen(podA.oauthRoutes);
  urlB = await listen(podB.oauthRoutes);
  client = await registerClient({ name: "oauth state test", redirectUris: [REDIRECT] });
});

after(async () => {
  await db.query("DELETE FROM mcp_tokens WHERE client_id = $1", [client.clientId]);
  await db.query("DELETE FROM mcp_refresh_tokens WHERE client_id = $1", [client.clientId]);
  await db.query("DELETE FROM mcp_clients WHERE client_id = $1", [client.clientId]);
  await db.query("DELETE FROM mcp_oauth_state WHERE payload->'client'->>'clientId' = $1", [client.clientId]);
  for (const srv of servers) srv.close();
  await db.end?.().catch(() => {});
});

async function authorize(base, scope = "tty:read") {
  const verifier = randomBytes(40).toString("base64url");
  const q = new URLSearchParams({
    client_id: client.clientId,
    redirect_uri: REDIRECT,
    response_type: "code",
    code_challenge: challengeFor(verifier),
    code_challenge_method: "S256",
    state: "st-1",
    scope,
  });
  const res = await fetch(`${base}/oauth/authorize?${q}`, { redirect: "manual" });
  assert.equal(res.status, 302);
  const location = res.headers.get("location");
  const cookie = res.headers.get("set-cookie").split(";")[0];
  const id = new URL(location, base).searchParams.get("request");
  return { verifier, id, cookie, location };
}

const consentGet = (base, a) => fetch(`${base}/oauth/continue?request=${encodeURIComponent(a.id)}`, { redirect: "manual", headers: { cookie: `${a.cookie}; ${session}`, "x-forwarded-for": "198.51.100.1" } });

const consentPost = (base, a, decision = "approve") =>
  fetch(`${base}/oauth/continue?request=${encodeURIComponent(a.id)}`, {
    method: "POST",
    redirect: "manual",
    headers: { cookie: `${a.cookie}; ${session}`, origin: base, "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": "198.51.100.1" },
    body: new URLSearchParams({ request: a.id, decision, access: "read" }),
  });

const exchange = (base, code, verifier, extra = {}) =>
  fetch(`${base}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": "198.51.100.2" },
    body: new URLSearchParams({ grant_type: "authorization_code", client_id: client.clientId, code, code_verifier: verifier, redirect_uri: REDIRECT, ...extra }),
  });

const codeFrom = (res) => new URL(res.headers.get("location")).searchParams.get("code");

test("authorize on pod A, consent on pod B, token on pod A", async () => {
  const a = await authorize(urlA);
  const page = await consentGet(urlB, a);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Connect to tty/);
  const approved = await consentPost(urlB, a);
  assert.equal(approved.status, 302);
  const code = codeFrom(approved);
  assert.ok(code);
  const res = await exchange(urlA, code, a.verifier);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.match(body.access_token, /^tty_mcp_/);
  assert.equal(body.scope, "tty:read");
});

test("the request is single use: a double consent submit mints one code", async () => {
  const a = await authorize(urlA);
  const [one, two] = await Promise.all([consentPost(urlA, a), consentPost(urlB, a)]);
  const codes = [one, two].filter((res) => res.status === 302 && new URL(res.headers.get("location")).searchParams.has("code"));
  assert.equal(codes.length, 1);
  const losing = [one, two].find((res) => !codes.includes(res));
  assert.equal(losing.status, 400);
  const rows = await db.query("SELECT count(*)::int AS n FROM mcp_oauth_state WHERE kind = 'code' AND payload->>'state' = 'st-1' AND payload->'client'->>'clientId' = $1", [client.clientId]);
  assert.ok(rows.rows[0].n >= 1);
});

test("deny redirects with access_denied and consumes the request", async () => {
  const a = await authorize(urlA);
  const denied = await consentPost(urlB, a, "deny");
  assert.equal(denied.status, 302);
  assert.equal(new URL(denied.headers.get("location")).searchParams.get("error"), "access_denied");
  const again = await consentPost(urlA, a);
  assert.equal(again.status, 400);
});

test("a code is single use and reuse on another pod revokes the issued tokens", async () => {
  const a = await authorize(urlA);
  const code = codeFrom(await consentPost(urlA, a));
  const first = await exchange(urlA, code, a.verifier);
  assert.equal(first.status, 200);
  const tokens = await first.json();
  const check = (token) => db.query("SELECT revoked_at FROM mcp_tokens WHERE token_hash = $1", [createHash("sha256").update(token).digest("hex")]);
  assert.equal((await check(tokens.access_token)).rows[0].revoked_at, null);
  const replay = await exchange(urlB, code, a.verifier);
  assert.equal(replay.status, 400);
  assert.equal((await replay.json()).error, "invalid_grant");
  assert.notEqual((await check(tokens.access_token)).rows[0].revoked_at, null);
  const refreshed = await fetch(`${urlA}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": "198.51.100.2" },
    body: new URLSearchParams({ grant_type: "refresh_token", client_id: client.clientId, refresh_token: tokens.refresh_token }),
  });
  assert.equal(refreshed.status, 400);
});

test("racing exchanges of one code across pods issue at most one live token set", async () => {
  const a = await authorize(urlA);
  const code = codeFrom(await consentPost(urlA, a));
  const results = await Promise.all([exchange(urlA, code, a.verifier), exchange(urlB, code, a.verifier), exchange(urlA, code, a.verifier), exchange(urlB, code, a.verifier)]);
  const bodies = await Promise.all(results.map((res) => res.json()));
  assert.equal(results.filter((res) => res.status === 200).length <= 1, true);
  const live = [];
  for (const body of bodies) {
    if (!body.access_token) continue;
    const { rows } = await db.query("SELECT revoked_at FROM mcp_tokens WHERE token_hash = $1", [createHash("sha256").update(body.access_token).digest("hex")]);
    if (rows[0].revoked_at === null) live.push(body);
  }
  const all = await db.query("SELECT family FROM mcp_oauth_state WHERE id = $1", [createHash("sha256").update(code).digest("hex")]);
  const family = all.rows[0].family;
  const stillLive = await db.query("SELECT count(*)::int AS n FROM mcp_tokens WHERE family = $1 AND revoked_at IS NULL", [family]);
  assert.equal(stillLive.rows[0].n, 0);
});

test("an expired request is refused on any pod", async () => {
  const a = await authorize(urlA);
  await db.query("UPDATE mcp_oauth_state SET expires_at = now() - interval '1 second' WHERE id = $1", [a.id]);
  assert.equal((await consentGet(urlB, a)).status, 400);
  assert.equal((await consentPost(urlB, a)).status, 400);
});

test("an expired code is refused on any pod", async () => {
  const a = await authorize(urlA);
  const code = codeFrom(await consentPost(urlA, a));
  await db.query("UPDATE mcp_oauth_state SET expires_at = now() - interval '1 second' WHERE id = $1", [createHash("sha256").update(code).digest("hex")]);
  const res = await exchange(urlB, code, a.verifier);
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, "invalid_grant");
});

test("a wrong verifier burns the code and an unknown code is invalid", async () => {
  const a = await authorize(urlA);
  const code = codeFrom(await consentPost(urlA, a));
  const bad = await exchange(urlB, code, randomBytes(40).toString("base64url"));
  assert.equal(bad.status, 400);
  const good = await exchange(urlA, code, a.verifier);
  assert.equal(good.status, 400);
  const unknown = await exchange(urlA, randomBytes(32).toString("base64url"), a.verifier);
  assert.equal(unknown.status, 400);
});

test("state lives only in the database and carries no plaintext code", async () => {
  const a = await authorize(urlA);
  const code = codeFrom(await consentPost(urlA, a));
  const { rows } = await db.query("SELECT id FROM mcp_oauth_state WHERE id = $1", [code]);
  assert.equal(rows.length, 0);
  const hashed = await db.query("SELECT kind FROM mcp_oauth_state WHERE id = $1", [createHash("sha256").update(code).digest("hex")]);
  assert.equal(hashed.rows[0].kind, "code");
});

test("cleanup removes rows expired for over an hour on the next insert", async () => {
  const id = `stale-${randomBytes(6).toString("hex")}`;
  await db.query("INSERT INTO mcp_oauth_state (kind, id, payload, expires_at) VALUES ('request', $1, '{}', now() - interval '2 hours')", [id]);
  await store.saveRequest({ client: { clientId: client.clientId } });
  const { rows } = await db.query("SELECT 1 FROM mcp_oauth_state WHERE id = $1", [id]);
  assert.equal(rows.length, 0);
});

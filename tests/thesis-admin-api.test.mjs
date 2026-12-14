import "./_db-guard.mjs";
import { ensureSchema } from "./_schema.mjs";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";

for (const file of [".env.local", ".env"]) if (existsSync(file)) process.loadEnvFile(file);
for (const key of ["SLACK_BOT_TOKEN", "SLACK_APP_TOKEN", "HACKATIME_CLIENT_ID", "HACKATIME_CLIENT_SECRET", "UNIFIED_AIRTABLE_API_KEY"]) delete process.env[key];
process.env.SLACK_SYNC = "off";
delete process.env.NODE_ENV;
const SECRET = "tas_test_api_8m2kQ9vXr4LwYc1Nf7Hb0sJd";
const KEY = "kthsA";
process.env.THESIS_ADMIN_SECRETS = `${KEY}:${SECRET},kthsB:another_secret_value_for_b_1234`;

const { appStore } = await import("../server/app-store.mjs");
const { adminStore } = await import("../server/admin-store.mjs");
const { identityStore } = await import("../server/identity-store.mjs");
const { isOwner } = await import("../server/owner.mjs");
const { THESIS_PREFIX, thesisAdminHandler } = await import("../server/thesis/admin-api.mjs");
const { pruneThesisAdminTables, thesisAdminDb } = await import("../server/thesis/admin-db.mjs");
const { sign, validate } = await import("./fixtures/thesis/validate.mjs");

const MAKER = "UFAKETHS01";
const OTHER = "UFAKETHS02";
const THIRD = "UFAKETHS03";
const ADMIN = "UFAKETHSA1";
const OWNER = "UFAKETHSO1";
const ADMIN_EMAIL = "admin-thesis@example.com";
const OWNER_EMAIL = "owner-thesis@example.com";

let server;
let base;
let db;

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/thesis/fixtures/${name}`, import.meta.url), "utf8"));

async function cleanup() {
  await db.query("DELETE FROM admin_log WHERE actor_slack_id LIKE 'UFAKETHS%' OR user_slack_id LIKE 'UFAKETHS%' OR actor_slack_id LIKE 'thesis:%'");
  await db.query("DELETE FROM shell_adjustments WHERE slack_id LIKE 'UFAKETHS%'");
  await db.query("DELETE FROM orders WHERE slack_id LIKE 'UFAKETHS%'");
  await db.query("DELETE FROM project_reviews WHERE project_id IN (SELECT id FROM projects WHERE slack_id LIKE 'UFAKETHS%')");
  await db.query("DELETE FROM projects WHERE slack_id LIKE 'UFAKETHS%'");
  await db.query("DELETE FROM bans WHERE slack_id LIKE 'UFAKETHS%'");
  await db.query("DELETE FROM user_flags WHERE slack_id LIKE 'UFAKETHS%'");
  await db.query("DELETE FROM rsvps WHERE slack_id LIKE 'UFAKETHS%'");
  await db.query("DELETE FROM identities WHERE slack_id LIKE 'UFAKETHS%'");
  await db.query("DELETE FROM thesis_nonces WHERE key_id LIKE 'ktha%' OR key_id LIKE 'kthsA%'");
  await db.query("DELETE FROM thesis_idempotency WHERE key_id LIKE 'kths%'");
}

await ensureSchema();

before(async () => {
  db = await adminStore.db();
  await thesisAdminDb();
  await cleanup();
  server = createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    thesisAdminHandler(req, res, url).catch((err) => {
      console.error(err);
      res.writeHead(500).end();
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  for (const [id, name] of [[MAKER, "thsmaker"], [OTHER, "thsother"], [THIRD, "thsthird"], [ADMIN, "thsadmin"], [OWNER, "thsowner"]]) {
    await db.query("INSERT INTO rsvps (slack_id, name, sub, name_source, name_rule, name_checked_at) VALUES ($1, $2, '', 'slack', 'display', now())", [id, name]);
  }
});

after(async () => {
  await cleanup();
  await new Promise((resolve) => server.close(resolve));
});

let counter = 0;
const nonce = () => `n${Date.now()}${++counter}${randomBytes(6).toString("hex")}`.padEnd(22, "x");

async function call(method, path, { query = "", body, role = "admin", pii = false, slack, actor, idem, nonceValue, timestamp, keyId = KEY, secret = SECRET, headers = {}, rawBody } = {}) {
  const payload = rawBody ?? (body === undefined ? "" : JSON.stringify(body));
  const slackId = slack === undefined ? (role === "superadmin" ? OWNER : ADMIN) : slack;
  const email = actor ?? (role === "superadmin" ? OWNER_EMAIL : ADMIN_EMAIL);
  const idempotencyKey = idem ?? (method === "GET" ? "" : `idem-${nonce()}`);
  const request = {
    timestamp: timestamp ?? Math.floor(Date.now() / 1000),
    keyId,
    actor: email,
    actorSlackId: slackId,
    role,
    pii,
    nonce: nonceValue ?? nonce(),
    method,
    path: `${THESIS_PREFIX}${path}`,
    query,
    idempotencyKey,
    body: payload,
  };
  const out = await fetch(`${base}${request.path}${query ? `?${query}` : ""}`, {
    method,
    headers: {
      "x-thesis-key-id": keyId,
      "x-thesis-timestamp": String(request.timestamp),
      "x-thesis-nonce": request.nonce,
      "x-thesis-actor": email,
      "x-thesis-actor-slack-id": slackId,
      "x-thesis-role": role,
      "x-thesis-pii": pii ? "1" : "0",
      ...(idempotencyKey && { "idempotency-key": idempotencyKey }),
      "x-thesis-signature": sign(secret, request),
      ...(payload && { "content-type": "application/json" }),
      ...headers,
    },
    body: payload || undefined,
  });
  const text = await out.text();
  return { status: out.status, headers: out.headers, text, body: text ? JSON.parse(text) : null, idem: idempotencyKey, nonce: request.nonce };
}

const ok = (response, status = 200) => assert.equal(response.status, status, response.text);
const schema = (name, value) => assert.deepEqual(validate(`admin-api-v1#/$defs/${name}`, value), []);
const errorCode = (response, status, code) => {
  assert.equal(response.status, status, response.text);
  assert.equal(response.body.error.code, code, response.text);
  schema("error", response.body);
};

async function seedProject(slackId, name, status, extra = {}) {
  const project = await appStore.createProject(slackId, {
    name,
    description: "a terminal app",
    codeUrl: `https://github.com/tty-tests/${name}`,
    demoUrl: "https://example.com/app",
    hackatimeProjects: [],
    usedAi: false,
    aiUsage: "",
    screenshotUrl: "https://tty.hackclub.com/prizes/aseprite.jpg",
  });
  await db.query("UPDATE projects SET status = $2, approved_hours = $3, approved_shells = $4, shell_rate = 5, reviewed_at = now() WHERE id = $1", [project.id, status, extra.hours ?? 0, extra.shells ?? 0]);
  return String(project.id);
}

const seedOrder = async (slackId, status, hours = 5) =>
  String((await db.query("INSERT INTO orders (slack_id, prize, prize_name, quantity, hours, value_cents, region, status) VALUES ($1, 'ths-test', 'Thesis test prize', 1, $2, $3, 'us', $4) RETURNING id", [slackId, hours, hours * 100, status])).rows[0].id);

test("a blank THESIS_ADMIN_SECRETS turns every route into an empty 404", async () => {
  const saved = process.env.THESIS_ADMIN_SECRETS;
  process.env.THESIS_ADMIN_SECRETS = "";
  try {
    const response = await call("GET", "/capabilities");
    assert.equal(response.status, 404);
    assert.equal(response.text, "");
    assert.equal((await fetch(`${base}${THESIS_PREFIX}/users`)).status, 404);
  } finally {
    process.env.THESIS_ADMIN_SECRETS = saved;
  }
});

test("signing checks answer in order", async () => {
  errorCode(await call("GET", "/capabilities", { headers: { "x-thesis-signature": "v1=zz" } }), 401, "unauthorized");
  errorCode(await call("GET", "/capabilities", { headers: { "x-thesis-nonce": "short" } }), 401, "unauthorized");
  errorCode(await call("GET", "/capabilities", { keyId: "unknownkey" }), 401, "unauthorized");
  errorCode(await call("GET", "/capabilities", { timestamp: Math.floor(Date.now() / 1000) - 301 }), 401, "stale_timestamp");
  errorCode(await call("GET", "/capabilities", { timestamp: Math.floor(Date.now() / 1000) + 301 }), 401, "stale_timestamp");
  errorCode(await call("GET", "/capabilities", { secret: "wrong-secret-wrong-secret-1" }), 401, "bad_signature");
  errorCode(await call("GET", "/capabilities", { headers: { "x-thesis-actor": "someone-else@example.com" } }), 401, "bad_signature");
  errorCode(await call("GET", "/capabilities", { query: "a=1", headers: {} }), 400, "invalid");
});

test("a nonce is stored only after the signature verifies, and a replay is refused", async () => {
  const value = nonce();
  errorCode(await call("GET", "/capabilities", { nonceValue: value, secret: "wrong-secret-wrong-secret-1" }), 401, "bad_signature");
  const first = await call("GET", "/capabilities", { nonceValue: value });
  ok(first);
  errorCode(await call("GET", "/capabilities", { nonceValue: value }), 401, "replayed");
  const stored = await db.query("SELECT count(*)::int AS n FROM thesis_nonces WHERE key_id = $1 AND nonce = $2", [KEY, value]);
  assert.equal(stored.rows[0].n, 1);
  ok(await call("GET", "/capabilities", { nonceValue: nonce(), keyId: "kthsB", secret: "another_secret_value_for_b_1234" }));
});

test("old nonces and idempotency rows are pruned", async () => {
  await db.query("INSERT INTO thesis_nonces (key_id, nonce, seen_at) VALUES ($1, 'oldnonce-AAAAAAAAAAAAAAA', now() - interval '601 seconds'), ($1, 'newnonce-AAAAAAAAAAAAAAA', now() - interval '100 seconds')", [KEY]);
  await db.query("INSERT INTO thesis_idempotency (key_id, idem_key, method, path, body_sha, state, created_at) VALUES ('kthsA', 'old-idem-key-1', 'POST', '/x', 'sha', 'done', now() - interval '25 hours'), ('kthsA', 'new-idem-key-1', 'POST', '/x', 'sha', 'done', now() - interval '23 hours')");
  await pruneThesisAdminTables();
  const nonces = (await db.query("SELECT nonce FROM thesis_nonces WHERE key_id = $1 AND nonce LIKE '%nonce-AAAA%'", [KEY])).rows.map((r) => r.nonce);
  assert.deepEqual(nonces, ["newnonce-AAAAAAAAAAAAAAA"]);
  const keys = (await db.query("SELECT idem_key FROM thesis_idempotency WHERE key_id = $1 AND idem_key LIKE '%-idem-key-1'", [KEY])).rows.map((r) => r.idem_key);
  assert.deepEqual(keys, ["new-idem-key-1"]);
});

test("personal data needs a superadmin", async () => {
  errorCode(await call("GET", "/users", { role: "admin", pii: true }), 403, "forbidden");
  errorCode(await call("GET", "/users", { role: "reviewer", pii: true }), 403, "forbidden");
  errorCode(await call("GET", "/users", { role: "system", pii: true }), 403, "forbidden");
});

test("roles: reviewers only read capabilities, system only reads, admins skip superadmin actions", async () => {
  ok(await call("GET", "/capabilities", { role: "reviewer" }));
  ok(await call("GET", "/capabilities", { role: "system", slack: "" }));
  for (const path of ["/users", "/projects", "/orders", "/activity", "/shop/items", "/nothing"]) errorCode(await call("GET", path, { role: "reviewer" }), 403, "forbidden");
  errorCode(await call("POST", `/users/${MAKER}/flags`, { role: "reviewer", body: { note: "nope nope" } }), 403, "forbidden");
  ok(await call("GET", "/users", { role: "system", slack: "", query: `q=${MAKER}` }));
  errorCode(await call("POST", `/users/${MAKER}/flags`, { role: "system", slack: "", body: { note: "nope nope" } }), 403, "forbidden");
  const order = await seedOrder(MAKER, "fulfilled");
  errorCode(await call("PUT", `/orders/${order}/fulfilment`, { role: "admin", body: { fulfilment_note: "secret" } }), 403, "forbidden");
  errorCode(await call("GET", `/orders/${order}/fulfilment`, { role: "admin" }), 403, "forbidden");
  errorCode(await call("GET", `/orders/${order}/fulfilment`, { role: "superadmin", pii: false }), 403, "forbidden");
});

test("an actor needs no Slack id, TTY role or owner entry", async () => {
  const response = await call("POST", `/users/${MAKER}/flags`, { slack: "", actor: "noslack@example.com", body: { note: "no slack id actor" } });
  ok(response);
  const row = (await db.query("SELECT actor_slack_id, actor_name, details FROM admin_log WHERE action = 'user.flag' AND user_slack_id = $1 ORDER BY id DESC LIMIT 1", [MAKER])).rows[0];
  assert.match(row.actor_slack_id, /^thesis:[0-9a-f]{16}$/);
  const extra = (await db.query("SELECT details FROM admin_log WHERE action = 'thesis.users.flag' AND actor_slack_id = $1 ORDER BY id DESC LIMIT 1", [row.actor_slack_id])).rows[0];
  assert.equal(extra.details.via, "thesis");
  assert.match(extra.details.actor, /^[0-9a-f]{16}$/);
  const dump = JSON.stringify((await db.query("SELECT * FROM admin_log WHERE actor_slack_id = $1", [row.actor_slack_id])).rows);
  assert.equal(dump.includes("noslack@example.com"), false);
  await db.query("DELETE FROM user_flags WHERE slack_id = $1", [MAKER]);
});

test("capabilities lists exactly what is implemented and matches the fixture", async () => {
  const response = await call("GET", "/capabilities");
  ok(response);
  schema("capabilities", response.body);
  const target = fixture("admin-api/capabilities-tty.json").body;
  assert.equal(response.body.program, target.program);
  assert.ok([target.contract_version, "1.2"].includes(response.body.contract_version));
  assert.deepEqual(response.body.currency, target.currency);
  assert.deepEqual(response.body.regions.map((r) => r.code), target.regions.map((r) => r.code));
  assert.deepEqual(response.body.pii_fields, target.pii_fields);
  assert.deepEqual(response.body.modules.map((m) => m.key).filter((k) => k !== "reconcile" && k !== "submissions"), target.modules.map((m) => m.key).filter((k) => k !== "reconcile" && k !== "submissions"));
  assert.deepEqual(response.body.modules.find((m) => m.key === "reconcile"), { key: "reconcile", actions: ["list"] });
  for (const key of ["users", "orders", "activity"]) assert.deepEqual(response.body.modules.find((m) => m.key === key), target.modules.find((m) => m.key === key));
  const projects = response.body.modules.find((m) => m.key === "projects");
  assert.deepEqual({ ...projects, actions: projects.actions.filter((a) => !["hours_holds", "release_hours_hold"].includes(a)) }, target.modules.find((m) => m.key === "projects"));
});

test("unknown modules answer 422, unknown paths 404, unknown keys 400", async () => {
  errorCode(await call("GET", "/journals"), 422, "unsupported");
  errorCode(await call("POST", "/budget/sync", { body: {} }), 422, "unsupported");
  errorCode(await call("GET", "/nowhere"), 404, "not_found");
  errorCode(await call("GET", "/users", { query: "bogus=1" }), 400, "invalid");
  const bogus = await call("GET", "/users", { query: "bogus=1" });
  assert.equal(bogus.body.error.field, "bogus");
  const body = await call("POST", `/users/${MAKER}/flags`, { body: { note: "valid note", extra: 1 } });
  errorCode(body, 400, "invalid");
  assert.equal(body.body.error.field, "extra");
  const limit = await call("GET", "/users", { query: "limit=0" });
  assert.equal(limit.body.error.field, "limit");
  errorCode(await call("GET", "/users", { query: "limit=201" }), 400, "invalid");
  errorCode(await call("GET", "/users", { query: "cursor=%%%" }), 400, "invalid");
  errorCode(await call("GET", "/users", { query: "limit=1&limit=2" }), 400, "invalid");
});

test("bodies over 256 KB are refused", async () => {
  const response = await call("POST", `/users/${MAKER}/flags`, { rawBody: JSON.stringify({ note: "x".repeat(300 * 1024) }) }).catch((err) => ({ failed: err }));
  if (response.failed) return assert.ok(response.failed);
  errorCode(response, 413, "invalid");
});

test("idempotency: replay, conflict, missing key, in progress", async () => {
  const idem = `idem-${nonce()}`;
  const first = await call("POST", `/users/${MAKER}/flags`, { idem, body: { note: "idempotent flag" } });
  ok(first);
  assert.equal(first.headers.get("idempotent-replayed"), null);
  const again = await call("POST", `/users/${MAKER}/flags`, { idem, body: { note: "idempotent flag" } });
  ok(again);
  assert.equal(again.headers.get("idempotent-replayed"), "true");
  assert.equal(again.body.flag.id, first.body.flag.id);
  const flags = await db.query("SELECT count(*)::int AS n FROM user_flags WHERE slack_id = $1 AND note = 'idempotent flag'", [MAKER]);
  assert.equal(flags.rows[0].n, 1);
  errorCode(await call("POST", `/users/${MAKER}/flags`, { idem, body: { note: "a different note" } }), 409, "idempotency_conflict");
  errorCode(await call("POST", `/users/${OTHER}/flags`, { idem, body: { note: "idempotent flag" } }), 409, "idempotency_conflict");
  errorCode(await call("POST", `/users/${MAKER}/flags`, { idem: "", body: { note: "no key given" } }), 400, "invalid");
  const missing = await call("POST", `/users/${MAKER}/flags`, { idem: "", body: { note: "no key given" } });
  assert.equal(missing.body.error.field, "idempotency-key");
  errorCode(await call("POST", `/users/${MAKER}/flags`, { idem: "short", body: { note: "bad key given" } }), 400, "invalid");
  const running = `idem-${nonce()}`;
  const { createHash } = await import("node:crypto");
  await db.query("INSERT INTO thesis_idempotency (key_id, idem_key, method, path, body_sha, caller, state) VALUES ($1, $2, 'POST', $3, $4, $5, 'running')", [
    KEY,
    running,
    `${THESIS_PREFIX}/users/${MAKER}/flags`,
    createHash("sha256").update(JSON.stringify({ note: "still running" })).digest("hex"),
    createHash("sha256").update(JSON.stringify([ADMIN_EMAIL, ADMIN, "admin", false])).digest("hex"),
  ]);
  errorCode(await call("POST", `/users/${MAKER}/flags`, { idem: running, body: { note: "still running" } }), 409, "in_progress");
  await db.query("DELETE FROM user_flags WHERE slack_id = $1", [MAKER]);
});

test("idempotency replays are bound to actor, role and pii", async () => {
  const idem = `idem-${nonce()}`;
  const body = { note: "bound to caller" };
  const first = await call("POST", `/users/${MAKER}/flags`, { idem, body });
  ok(first);
  errorCode(await call("POST", `/users/${MAKER}/flags`, { idem, body, actor: "someone-else@example.com" }), 409, "idempotency_conflict");
  errorCode(await call("POST", `/users/${MAKER}/flags`, { idem, body, slack: THIRD }), 409, "idempotency_conflict");
  errorCode(await call("POST", `/users/${MAKER}/flags`, { idem, body, role: "superadmin", slack: ADMIN, actor: ADMIN_EMAIL }), 409, "idempotency_conflict");
  errorCode(await call("POST", `/users/${MAKER}/flags`, { idem, body, role: "superadmin", pii: true, slack: ADMIN, actor: ADMIN_EMAIL }), 409, "idempotency_conflict");
  const same = await call("POST", `/users/${MAKER}/flags`, { idem, body });
  ok(same);
  assert.equal(same.headers.get("idempotent-replayed"), "true");
  assert.equal(same.body.flag.id, first.body.flag.id);
  await db.query("DELETE FROM user_flags WHERE slack_id = $1", [MAKER]);
});

test("a failed action is replayed from the stored answer too", async () => {
  const idem = `idem-${nonce()}`;
  const first = await call("POST", `/users/${MAKER}/unban`, { idem, body: {} });
  errorCode(first, 409, "conflict");
  const again = await call("POST", `/users/${MAKER}/unban`, { idem, body: {} });
  errorCode(again, 409, "conflict");
  assert.equal(again.headers.get("idempotent-replayed"), "true");
});

test("users: list, filters, pagination, schema", async () => {
  await db.query("DELETE FROM orders WHERE slack_id LIKE 'UFAKETHS%'");
  await seedProject(MAKER, "ths-list", "approved", { hours: 4, shells: 20 });
  await db.query("INSERT INTO user_flags (slack_id, note, created_by) VALUES ($1, 'looks odd', $2)", [OTHER, ADMIN]);
  const all = await call("GET", "/users", { query: "q=UFAKETHS&limit=200" });
  ok(all);
  schema("userList", all.body);
  const ids = all.body.data.map((u) => u.id);
  for (const id of [MAKER, OTHER, THIRD, ADMIN, OWNER]) assert.ok(ids.includes(id), id);
  const maker = all.body.data.find((u) => u.id === MAKER);
  assert.equal(maker.display_name, "thsmaker");
  assert.equal(maker.projects, 1);
  assert.equal(maker.approved_hours, 4);
  assert.deepEqual(maker.balance, { amount: "20.00", unit: "shells" });
  assert.equal(maker.avatar_url, null);
  assert.equal("pii" in maker, false);
  const flagged = await call("GET", "/users", { query: "q=UFAKETHS&status=flagged" });
  assert.deepEqual(flagged.body.data.map((u) => u.id), [OTHER]);
  assert.equal(flagged.body.data[0].open_flags, 1);
  const byBalance = await call("GET", "/users", { query: "q=UFAKETHS&sort=balance&limit=1" });
  assert.equal(byBalance.body.data[0].id, MAKER);
  const pageOne = await call("GET", "/users", { query: "q=UFAKETHS&limit=2" });
  assert.equal(pageOne.body.data.length, 2);
  assert.equal(pageOne.body.total, 5);
  assert.ok(pageOne.body.next_cursor);
  const pageTwo = await call("GET", "/users", { query: `q=UFAKETHS&limit=2&cursor=${pageOne.body.next_cursor}` });
  assert.equal(pageTwo.body.data.length, 2);
  const last = await call("GET", "/users", { query: `q=UFAKETHS&limit=2&cursor=${pageTwo.body.next_cursor}` });
  assert.equal(last.body.data.length, 1);
  assert.equal(last.body.next_cursor, null);
  assert.equal(new Set([...pageOne.body.data, ...pageTwo.body.data, ...last.body.data].map((u) => u.id)).size, 5);
  errorCode(await call("GET", "/users", { query: "status=weird" }), 400, "invalid");
  await db.query("DELETE FROM user_flags WHERE slack_id = $1", [OTHER]);
});

test("users: detail has no personal data and never touches identities without pii", async () => {
  await identityStore.save(MAKER, { firstName: "Mak", lastName: "Er", email: "maker@example.com", phone: "555", birthday: "2010-01-01", addressLine1: "1 Test St", city: "Town", state: "VT", postalCode: "05482", country: "US", verificationStatus: "verified", yswsEligible: true });
  const reads = [];
  const original = identityStore.row;
  identityStore.row = (...args) => {
    reads.push(args[0]);
    return original.apply(identityStore, args);
  };
  try {
    const admin = await call("GET", `/users/${MAKER}`);
    ok(admin);
    schema("userDetail", admin.body);
    assert.equal("pii" in admin.body.user, false);
    assert.equal(admin.text.includes("maker@example.com"), false);
    const unflagged = await call("GET", `/users/${MAKER}`, { role: "superadmin", pii: false });
    ok(unflagged);
    assert.equal("pii" in unflagged.body.user, false);
    const listWithPii = await call("GET", "/users", { role: "superadmin", pii: true, query: `q=${MAKER}` });
    ok(listWithPii);
    assert.equal(listWithPii.text.includes("maker@example.com"), false);
    assert.deepEqual(reads, []);
    const before = Number((await db.query("SELECT count(*) FROM admin_log WHERE action = 'identity.read' AND user_slack_id = $1", [MAKER])).rows[0].count);
    const superadmin = await call("GET", `/users/${MAKER}`, { role: "superadmin", pii: true });
    ok(superadmin);
    schema("userDetail", superadmin.body);
    assert.equal(superadmin.body.user.pii.email, "maker@example.com");
    assert.equal(superadmin.body.user.pii.name, "Mak Er");
    assert.equal(superadmin.body.user.pii.address.country, "US");
    assert.equal(typeof superadmin.body.user.pii.age_years, "number");
    assert.equal(superadmin.text.includes("2010-01-01"), false);
    assert.deepEqual(reads, [MAKER]);
    const after = Number((await db.query("SELECT count(*) FROM admin_log WHERE action = 'identity.read' AND user_slack_id = $1", [MAKER])).rows[0].count);
    assert.equal(after, before + 1);
  } finally {
    identityStore.row = original;
  }
  errorCode(await call("GET", "/users/UFAKETHSNONE"), 404, "not_found");
  errorCode(await call("GET", "/users/not-a-slack-id"), 404, "not_found");
});

test("users: detail lists projects, orders, bans, flags and a revert shortfall", async () => {
  await db.query("DELETE FROM projects WHERE slack_id = $1", [OTHER]);
  const approved = await seedProject(OTHER, "ths-short", "approved", { hours: 4, shells: 20 });
  await seedOrder(OTHER, "fulfilled", 18);
  const response = await call("GET", `/users/${OTHER}`);
  ok(response);
  schema("userDetail", response.body);
  assert.equal(response.body.projects[0].id, approved);
  assert.equal(response.body.orders.length, 1);
  assert.deepEqual(response.body.balance.available, { amount: "2.00", unit: "shells" });
  assert.deepEqual(response.body.balance.spent, { amount: "18.00", unit: "shells" });
  assert.deepEqual(response.body.revert_shortfall, { amount: "18.00", unit: "shells" });
  const none = await call("GET", `/users/${THIRD}`);
  ok(none);
  assert.equal(none.body.revert_shortfall, null);
  await db.query("DELETE FROM orders WHERE slack_id = $1", [OTHER]);
  await db.query("DELETE FROM projects WHERE slack_id = $1", [OTHER]);
});

test("users: ban, unban, flags, balance and ledger", async () => {
  errorCode(await call("POST", `/users/${ADMIN}/ban`, { slack: ADMIN, body: { reason: "ban myself" } }), 409, "conflict");
  errorCode(await call("POST", `/users/${THIRD}/ban`, { body: { reason: "no" } }), 400, "invalid");
  errorCode(await call("POST", `/users/${THIRD}/ban`, { body: { reason: "temporary", expires_at: "2030-01-01T00:00:00Z" } }), 400, "invalid");
  errorCode(await call("POST", "/users/UFAKETHSNONE/ban", { body: { reason: "nobody home" } }), 404, "not_found");
  const banned = await call("POST", `/users/${THIRD}/ban`, { body: { reason: "spam accounts", expires_at: null } });
  ok(banned);
  assert.equal(banned.body.user.banned, true);
  assert.equal(banned.body.user.id, THIRD);
  errorCode(await call("POST", `/users/${THIRD}/ban`, { body: { reason: "spam accounts" } }), 409, "conflict");
  const unbanned = await call("POST", `/users/${THIRD}/unban`, { body: {} });
  ok(unbanned);
  assert.equal(unbanned.body.user.banned, false);
  errorCode(await call("POST", `/users/${THIRD}/unban`, { body: {} }), 409, "conflict");
  const extra = await db.query("SELECT details FROM admin_log WHERE action = 'thesis.users.ban' AND user_slack_id = $1", [THIRD]);
  assert.equal(extra.rows[0].details.via, "thesis");

  const flagged = await call("POST", `/users/${THIRD}/flags`, { body: { note: "check later" } });
  ok(flagged);
  assert.equal(flagged.body.flag.note, "check later");
  assert.equal(flagged.body.flag.cleared_at, null);
  assert.equal(flagged.body.flag.by.slack_id, ADMIN);
  const cleared = await call("DELETE", `/users/${THIRD}/flags/${flagged.body.flag.id}`);
  ok(cleared);
  assert.ok(cleared.body.flag.cleared_at);
  assert.equal(cleared.body.flag.cleared_by.slack_id, ADMIN);
  errorCode(await call("DELETE", `/users/${THIRD}/flags/${flagged.body.flag.id}`), 404, "not_found");
  errorCode(await call("DELETE", `/users/${THIRD}/flags/abc`), 404, "not_found");
  errorCode(await call("POST", `/users/${THIRD}/flags`, { body: { note: "x" } }), 400, "invalid");

  const grant = await call("POST", `/users/${THIRD}/balance`, { body: { amount: "12.50", reason: "welcome gift", kind: "manual" } });
  ok(grant);
  schema("balanceAdjusted", grant.body);
  assert.deepEqual(grant.body.adjustment.amount, { amount: "12.50", unit: "shells" });
  assert.deepEqual(grant.body.balance.available, { amount: "12.50", unit: "shells" });
  assert.equal(grant.body.adjustment.by.slack_id, ADMIN);
  errorCode(await call("POST", `/users/${THIRD}/balance`, { body: { amount: "-20", reason: "too much taken" } }), 409, "conflict");
  errorCode(await call("POST", `/users/${THIRD}/balance`, { body: { amount: "300", reason: "too much given" } }), 409, "conflict");
  errorCode(await call("POST", `/users/${THIRD}/balance`, { body: { amount: "1.234", reason: "three places" } }), 400, "invalid");
  errorCode(await call("POST", `/users/${THIRD}/balance`, { body: { amount: 5, reason: "number type" } }), 400, "invalid");
  errorCode(await call("POST", `/users/${THIRD}/balance`, { body: { amount: "5", reason: "bad kind", kind: "referral_reward" } }), 400, "invalid");
  errorCode(await call("POST", `/users/${ADMIN}/balance`, { body: { amount: "5", reason: "to myself" } }), 409, "conflict");
  const big = await call("POST", `/users/${THIRD}/balance`, { role: "superadmin", body: { amount: "300", reason: "owner grant", kind: "correction" } });
  ok(big);
  assert.deepEqual(big.body.balance.available, { amount: "312.50", unit: "shells" });
  const taken = await call("POST", `/users/${THIRD}/balance`, { body: { amount: "-2.50", reason: "correction down", kind: "correction" } });
  ok(taken);
  const ledger = await call("GET", `/users/${THIRD}/ledger`);
  ok(ledger);
  assert.equal(ledger.body.data.length, 3);
  assert.equal(ledger.body.total, 3);
  for (const entry of ledger.body.data) schema("ledgerEntry", entry);
  assert.deepEqual(ledger.body.data.map((e) => e.amount.amount), ["-2.50", "300.00", "12.50"]);
  const page = await call("GET", `/users/${THIRD}/ledger`, { query: "limit=2" });
  assert.equal(page.body.data.length, 2);
  assert.ok(page.body.next_cursor);
  errorCode(await call("GET", "/users/UFAKETHSNONE/ledger"), 404, "not_found");
});

test("projects: list, get with history and shortfall, allow_reship", async () => {
  const rejected = await seedProject(MAKER, "ths-rejected", "rejected");
  const approved = await seedProject(OTHER, "ths-approved", "approved", { hours: 4, shells: 20 });
  await seedOrder(OTHER, "fulfilled", 18);
  await db.query(
    "INSERT INTO project_reviews (project_id, stage, reviewer_slack_id, decision, approved_hours, tracked_hours, technical_notes) VALUES ($1, 't2', $2, 'approved', 4, 4, 'a custom renderer with several features')",
    [approved, ADMIN],
  );
  await adminStore.log({ slackId: ADMIN, name: "Thesis" }, "project.test", `project:${approved}`, OTHER, { note: "history entry" });

  const list = await call("GET", "/projects", { query: "q=ths-&limit=50" });
  ok(list);
  assert.ok(list.body.data.length >= 2);
  for (const item of list.body.data) {
    assert.equal(typeof item.id, "string");
    assert.equal(item.ship_id === null || typeof item.ship_id === "string", true);
    assert.equal(typeof item.permanently_rejected, "boolean");
    assert.equal(validate("admin-api-v1#/$defs/person", item.owner).length, 0);
  }
  const byStatus = await call("GET", "/projects", { query: "status=rejected&q=ths-rejected" });
  assert.deepEqual(byStatus.body.data.map((p) => p.id), [rejected]);
  assert.equal(byStatus.body.data[0].title, "ths-rejected");
  errorCode(await call("GET", "/projects", { query: "status=weird" }), 400, "invalid");

  const detail = await call("GET", `/projects/${approved}`);
  ok(detail);
  schema("projectDetail", detail.body);
  assert.equal(detail.body.project.description, "a terminal app");
  assert.deepEqual(detail.body.project.revert_shortfall, { amount: "18.00", unit: "shells" });
  assert.ok(detail.body.project.history.some((h) => h.kind === "review.t2.approved"));
  assert.ok(detail.body.project.history.some((h) => h.kind === "project.test" && h.detail.includes("history entry")));
  const noShortfall = await call("GET", `/projects/${rejected}`);
  assert.equal(noShortfall.body.project.revert_shortfall, null);
  errorCode(await call("GET", "/projects/999999999"), 404, "not_found");
  errorCode(await call("GET", "/projects/abc"), 404, "not_found");

  errorCode(await call("POST", `/projects/${approved}/allow_reship`, { body: { reason: "not rejected" } }), 409, "conflict");
  errorCode(await call("POST", `/projects/${rejected}/allow_reship`, { body: { reason: "x" } }), 400, "invalid");
  const reship = await call("POST", `/projects/${rejected}/allow_reship`, { body: { reason: "maker fixed the repo" } });
  ok(reship);
  assert.equal(reship.body.project.status, "changes");
  const log = await db.query("SELECT details FROM admin_log WHERE action = 'thesis.projects.allow_reship' AND target = $1", [`project:${rejected}`]);
  assert.equal(log.rows[0].details.reason, "maker fixed the repo");
  const permanent = await seedProject(MAKER, "ths-permanent", "rejected");
  const column = await db.query("SELECT 1 FROM information_schema.columns WHERE table_name = 'projects' AND column_name = 'permanently_rejected'");
  if (column.rows[0]) {
    await db.query("UPDATE projects SET permanently_rejected = true WHERE id = $1", [permanent]);
    errorCode(await call("POST", `/projects/${permanent}/allow_reship`, { body: { reason: "should not work" } }), 409, "conflict");
    assert.equal((await call("GET", `/projects/${permanent}`)).body.project.permanently_rejected, true);
  }
  await db.query("DELETE FROM orders WHERE slack_id = $1", [OTHER]);
});

test("orders: list, detail, state machine and fulfilment", async () => {
  await db.query("DELETE FROM orders WHERE slack_id LIKE 'UFAKETHS%'");
  await db.query("DELETE FROM shell_adjustments WHERE slack_id = $1", [MAKER]);
  await db.query("DELETE FROM projects WHERE slack_id = $1", [MAKER]);
  await seedProject(MAKER, "ths-orders", "approved", { hours: 10, shells: 50 });
  const pending = await seedOrder(MAKER, "pending", 5);
  const second = await seedOrder(MAKER, "pending", 7);

  const list = await call("GET", "/orders", { query: "status=pending&q=UFAKETHS01" });
  ok(list);
  schema("orderList", list.body);
  assert.deepEqual(list.body.data.map((o) => o.id), [pending, second]);
  assert.equal(list.body.data[0].item.name, "Thesis test prize");
  assert.equal(list.body.data[0].region, "us");
  assert.equal(list.body.data[0].user.display_name, "thsmaker");
  assert.equal((await call("GET", "/orders", { query: "status=refunded" })).body.data.length, 0);
  errorCode(await call("GET", "/orders", { query: "status=bogus" }), 400, "invalid");

  const detail = await call("GET", `/orders/${pending}`);
  ok(detail);
  assert.equal(detail.body.order.id, pending);
  assert.equal("fulfilment_note" in detail.body.order, false);
  assert.equal("pii" in detail.body.user, false);
  assert.equal("country_mismatch" in detail.body.order, false);
  assert.equal(detail.body.other_orders.length, 1);
  assert.deepEqual(detail.body.user.balance.reserved, { amount: "12.00", unit: "shells" });
  schema("balance", detail.body.user.balance);
  const { ship_country: shipCountry, history, ...summary } = detail.body.order;
  schema("orderSummary", summary);
  assert.equal(shipCountry, null);
  assert.ok(Array.isArray(history));
  errorCode(await call("GET", "/orders/999999999"), 404, "not_found");

  errorCode(await call("POST", `/orders/${pending}/reject`, { body: {} }), 400, "invalid");
  errorCode(await call("POST", `/orders/${pending}/reopen`, { body: {} }), 409, "conflict");
  const fulfilled = await call("POST", `/orders/${pending}/fulfil`, { body: { note: "shipped today", fulfilment_note: "code ABC-123" } });
  ok(fulfilled);
  assert.equal(fulfilled.body.order.status, "fulfilled");
  assert.equal(fulfilled.body.order.has_fulfilment_note, true);
  assert.equal(fulfilled.text.includes("ABC-123"), false);
  errorCode(await call("POST", `/orders/${pending}/fulfil`, { body: {} }), 409, "conflict");

  const rejected = await call("POST", `/orders/${second}/reject`, { body: { reason: "out of stock" } });
  ok(rejected);
  assert.equal(rejected.body.order.status, "rejected");
  assert.equal(rejected.body.order.status_note, "out of stock");
  const reopened = await call("POST", `/orders/${second}/reopen`, { body: {} });
  ok(reopened);
  assert.equal(reopened.body.order.status, "pending");
  const cancelled = await call("POST", `/orders/${second}/cancel`, { body: { reason: "maker asked" } });
  ok(cancelled);
  assert.equal(cancelled.body.order.status, "cancelled");
  const reopenedAgain = await call("POST", `/orders/${second}/cancel`, { body: {} });
  errorCode(reopenedAgain, 409, "conflict");
  const own = await seedOrder(ADMIN, "pending", 1);
  errorCode(await call("POST", `/orders/${own}/fulfil`, { body: {} }), 409, "conflict");

  errorCode(await call("PUT", `/orders/${pending}/fulfilment`, { role: "admin", body: { fulfilment_note: "x" } }), 403, "forbidden");
  const read = await call("GET", `/orders/${pending}/fulfilment`, { role: "superadmin", pii: true });
  ok(read);
  assert.equal(read.body.order_id, pending);
  assert.equal(read.body.fulfilment_note, "code ABC-123");
  schema("pii", read.body.recipient);
  const logged = await db.query("SELECT details FROM admin_log WHERE action = 'identity.read' AND target = $1 AND actor_slack_id = $2", [`order:${pending}`, OWNER]);
  assert.equal(logged.rows.length, 1);
  assert.equal(logged.rows[0].details.via, "thesis");
  const written = await call("PUT", `/orders/${pending}/fulfilment`, { role: "superadmin", body: { fulfilment_note: "code NEW-999" } });
  ok(written);
  assert.equal((await call("GET", `/orders/${pending}/fulfilment`, { role: "superadmin", pii: true })).body.fulfilment_note, "code NEW-999");
  const cleared = await call("PUT", `/orders/${pending}/fulfilment`, { role: "superadmin", body: { fulfilment_note: "" } });
  ok(cleared);
  assert.equal(cleared.body.order.has_fulfilment_note, false);
  errorCode(await call("PUT", `/orders/${second}/fulfilment`, { role: "superadmin", body: { fulfilment_note: "not fulfilled" } }), 409, "conflict");
  errorCode(await call("GET", "/orders/999999999/fulfilment", { role: "superadmin", pii: true }), 404, "not_found");

  const withPii = await call("GET", `/orders/${pending}`, { role: "superadmin", pii: true });
  ok(withPii);
  assert.ok(withPii.body.user.pii);
  assert.equal(typeof withPii.body.order.country_mismatch, "boolean");
});

test("the identity budget limits personal data reads", async () => {
  const actorSlack = "UFAKETHSB1";
  let limited = null;
  for (let i = 0; i < 62 && !limited; i++) {
    const response = await call("GET", `/users/${MAKER}`, { role: "superadmin", pii: true, slack: actorSlack });
    if (response.status === 429) limited = response;
  }
  assert.ok(limited);
  errorCode(limited, 429, "rate_limited");
  assert.equal(limited.headers.get("retry-after"), "60");
});

test("activity: newest first, filters, thesis rows and no personal data", async () => {
  const response = await call("GET", "/activity", { query: "limit=200" });
  ok(response);
  assert.ok(response.body.data.length > 0);
  const times = response.body.data.map((e) => e.at);
  assert.deepEqual(times, [...times].sort().reverse());
  const filtered = await call("GET", "/activity", { query: `action=thesis.users.ban&target=user:${THIRD}` });
  ok(filtered);
  assert.equal(filtered.body.data.length, 1);
  const entry = filtered.body.data[0];
  assert.equal(entry.via, "thesis");
  assert.equal(entry.user.slack_id, THIRD);
  assert.equal(entry.actor.slack_id, ADMIN);
  assert.equal(filtered.text.includes("example.com"), false);
  const byActor = await call("GET", "/activity", { query: `actor=${ADMIN}&limit=1` });
  assert.equal(byActor.body.data.length, 1);
  assert.ok(byActor.body.next_cursor);
  const none = await call("GET", "/activity", { query: "target=nothing-here" });
  assert.deepEqual(none.body, { data: [], next_cursor: null, total: 0 });
  errorCode(await call("GET", "/activity", { query: "x=1" }), 400, "invalid");
});

test("a Thesis superadmin counts as an owner in the store, an admin does not", async () => {
  assert.equal(isOwner({ slackId: "UFAKETHSZZ", thesisSuperadmin: true }), true);
  assert.equal(isOwner({ slackId: "UFAKETHSZZ", thesisSuperadmin: false }), false);
  assert.equal(isOwner({ slackId: "UFAKETHSZZ" }), false);
  assert.equal(isOwner({ slackId: undefined }), false);
  const saved = process.env.ADMIN_SLACK_IDS;
  process.env.ADMIN_SLACK_IDS = "UFAKETHSZZ";
  try {
    assert.equal(isOwner({ slackId: "UFAKETHSZZ" }), true);
  } finally {
    process.env.ADMIN_SLACK_IDS = saved;
  }
});

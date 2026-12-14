import "./_db-guard.mjs";
import { ensureSchema } from "./_schema.mjs";
import { after, before, mock, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";

for (const file of [".env.local", ".env"]) if (existsSync(file)) process.loadEnvFile(file);
for (const key of ["SLACK_BOT_TOKEN", "SLACK_APP_TOKEN", "HACKATIME_CLIENT_ID", "HACKATIME_CLIENT_SECRET", "UNIFIED_AIRTABLE_API_KEY", "HACKCLUB_CDN_API_KEY"]) delete process.env[key];
process.env.SLACK_SYNC = "off";
process.env.UNIFIED_SYNC = "off";
delete process.env.NODE_ENV;
process.env.REVIEW_PROVIDER = "thesis";
process.env.THESIS_INGEST_SECRET = "ingsec_test_ingest_secret_value";
delete process.env.THESIS_INGEST_URL;
const SECRET = "tas_test_shipfail_4nQ8vXr2LwYc1Nf7Hb0sJdK";
const KEY = "kthrS";
process.env.THESIS_ADMIN_SECRETS = `${KEY}:${SECRET}`;

const { appStore } = await import("../server/app-store.mjs");
const { adminStore } = await import("../server/admin-store.mjs");
const { identityStore } = await import("../server/identity-store.mjs");
const { adminTools } = await import("../server/mcp/tools/admin.mjs");
const { HOURLY_DELAY_MS, MAX_ATTEMPTS, RETRY_DELAYS_MS, listFailedThesisShips, processShip } = await import("../server/thesis/ship-queue.mjs");
const { THESIS_PREFIX, thesisAdminHandler } = await import("../server/thesis/admin-api.mjs");
const { thesisAdminDb } = await import("../server/thesis/admin-db.mjs");
const { sign, validate } = await import("./fixtures/thesis/validate.mjs");

const MAKER = "UFAKESHF001";
const ADMIN = "UFAKESHF002";
let server;
let base;
let db;
let counter = 0;
const realRow = identityStore.row;
const realOpen = identityStore.open;

async function cleanup() {
  await db.query("DELETE FROM projects WHERE slack_id LIKE 'UFAKESHF%'");
  await db.query("DELETE FROM thesis_nonces WHERE key_id = $1", [KEY]);
}

await ensureSchema();

before(async () => {
  db = await adminStore.db();
  await thesisAdminDb();
  await appStore.db();
  await cleanup();
  server = createServer((req, res) => {
    thesisAdminHandler(req, res, new URL(req.url, "http://localhost")).catch((err) => {
      console.error(err);
      res.writeHead(500).end();
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  identityStore.row = realRow;
  identityStore.open = realOpen;
  await cleanup();
  await new Promise((resolve) => server.close(resolve));
});

const nonce = () => `s${Date.now()}${++counter}${randomBytes(6).toString("hex")}`.padEnd(22, "x");

async function call(method, path, { query = "", body, role = "admin" } = {}) {
  const payload = body === undefined ? "" : JSON.stringify(body);
  const email = "admin-shipfail@example.com";
  const idempotencyKey = method === "GET" ? "" : `idem-${nonce()}`;
  const request = { timestamp: Math.floor(Date.now() / 1000), keyId: KEY, actor: email, actorSlackId: role === "system" ? "" : ADMIN, role, pii: false, nonce: nonce(), method, path: `${THESIS_PREFIX}${path}`, query, idempotencyKey, body: payload };
  const out = await fetch(`${base}${request.path}${query ? `?${query}` : ""}`, {
    method,
    headers: {
      "x-thesis-key-id": KEY,
      "x-thesis-timestamp": String(request.timestamp),
      "x-thesis-nonce": request.nonce,
      "x-thesis-actor": email,
      "x-thesis-actor-slack-id": request.actorSlackId,
      "x-thesis-role": role,
      "x-thesis-pii": "0",
      ...(idempotencyKey && { "idempotency-key": idempotencyKey }),
      "x-thesis-signature": sign(SECRET, request),
      ...(payload && { "content-type": "application/json" }),
    },
    body: payload || undefined,
  });
  const text = await out.text();
  return { status: out.status, text, body: text ? JSON.parse(text) : null };
}

async function ship({ status = "pending", attempts = 0, shipStatus = "submitted" } = {}) {
  const { rows } = await db.query(
    `INSERT INTO projects (slack_id, name, description, code_url, demo_url, hackatime_projects, status, used_ai, ai_usage, screenshot_url, submitted_at)
     VALUES ($1, $2, 'ship failed test', 'https://github.com/tty-tests/shipfailed', 'https://example.com/app', ARRAY['pocket'], $3, false, '', 'https://example.com/shot.png', now())
     RETURNING id`,
    [MAKER, `ship failed ${++counter}`, shipStatus],
  );
  const id = String(rows[0].id);
  await db.query("INSERT INTO thesis_ships (project_id, status, attempts, last_error) VALUES ($1, $2, $3, $4)", [id, status, attempts, status === "failed" ? "gave up after 52 attempts: couldn't reach Thesis" : ""]);
  return id;
}

async function claim(id, attempts = 0) {
  const { rows } = await db.query("UPDATE thesis_ships SET status = 'sending', claimed_at = now(), attempts = $2 WHERE project_id = $1 RETURNING cycle, claimed_at", [id, attempts]);
  return { projectId: id, cycle: rows[0].cycle, attempts, claimedAt: rows[0].claimed_at };
}

const row = async (id) => (await db.query("SELECT status, attempts, last_error, EXTRACT(EPOCH FROM (next_attempt_at - now())) AS wait FROM thesis_ships WHERE project_id = $1", [id])).rows[0];

const validIdentity = () => {
  identityStore.row = async () => ({ updated_at: new Date(), region_changed_at: null });
  identityStore.open = async () => ({ email: "maker@example.com", firstName: "Ada", lastName: "Lovelace" });
};
const brokenIdentity = () => {
  identityStore.row = async () => {
    throw new Error("connection terminated");
  };
};
const restoreIdentity = () => {
  identityStore.row = realRow;
  identityStore.open = realOpen;
};

test("retry schedule is 1m, 5m, 15m, then hourly for 48 retries", () => {
  assert.deepEqual(RETRY_DELAYS_MS, [60_000, 300_000, 900_000]);
  assert.equal(HOURLY_DELAY_MS, 3_600_000);
  assert.equal(MAX_ATTEMPTS, 3 + 48 + 1);
});

test("an identity read error leaves the ship pending, not failed", async () => {
  const id = await ship();
  brokenIdentity();
  try {
    for (const [attempts, seconds] of [[0, 60], [1, 300], [2, 900], [3, 3600], [20, 3600]]) {
      await db.query("UPDATE thesis_ships SET status = 'pending' WHERE project_id = $1", [id]);
      await processShip(await claim(id, attempts), { missing: [] });
      const r = await row(id);
      assert.equal(r.status, "pending");
      assert.equal(r.attempts, attempts + 1);
      assert.match(r.last_error, /couldn't read the maker's identity/);
      assert.ok(Math.abs(Number(r.wait) - seconds) < 5, `${attempts}: ${r.wait}`);
    }
  } finally {
    restoreIdentity();
  }
});

test("an absent identity row fails with missing maker.email", async () => {
  const id = await ship();
  const log = mock.method(console, "error", () => {});
  try {
    await processShip(await claim(id), { missing: [] });
  } finally {
    log.mock.restore();
  }
  const r = await row(id);
  assert.equal(r.status, "failed");
  assert.match(r.last_error, /missing maker\.email/);
  const lines = log.mock.calls.map((c) => c.arguments.join(" ")).filter((l) => l.includes(id));
  assert.equal(lines.length, 1);
  assert.match(lines[0], new RegExp(`project ${id} failed after 1 attempts`));
  assert.doesNotMatch(lines[0], /email|maker@/);
});

test("an unexpected error never reaches failed, however many attempts", async () => {
  const id = await ship();
  validIdentity();
  const log = mock.method(console, "error", () => {});
  try {
    for (const attempts of [0, 5, MAX_ATTEMPTS - 1, MAX_ATTEMPTS + 100]) {
      await db.query("UPDATE thesis_ships SET status = 'pending' WHERE project_id = $1", [id]);
      await processShip(await claim(id, attempts), {});
      const r = await row(id);
      assert.equal(r.status, "pending", `attempts ${attempts}`);
      assert.ok(Math.abs(Number(r.wait) - 3600) < 5);
    }
  } finally {
    log.mock.restore();
    restoreIdentity();
  }
});

test("a transient Thesis error gives up as failed only after the last attempt", async () => {
  const id = await ship();
  validIdentity();
  const config = { url: "http://127.0.0.1:9/ingest", secret: "x", missing: [] };
  const log = mock.method(console, "error", () => {});
  try {
    await processShip(await claim(id, MAX_ATTEMPTS - 2), config);
    assert.equal((await row(id)).status, "pending");
    await db.query("UPDATE thesis_ships SET status = 'pending' WHERE project_id = $1", [id]);
    await processShip(await claim(id, MAX_ATTEMPTS - 1), config);
    const r = await row(id);
    assert.equal(r.status, "failed");
    assert.match(r.last_error, /gave up after 52 attempts/);
    assert.equal(log.mock.calls.filter((c) => c.arguments.join(" ").includes(`project ${id} failed`)).length, 1);
  } finally {
    log.mock.restore();
    restoreIdentity();
  }
});

test("failed ships are listed, in the overview and in the attention list", async () => {
  const failed = await ship({ status: "failed", attempts: 52 });
  const pending = await ship({ status: "pending" });
  const list = await call("GET", "/submissions/failed", { query: "limit=200" });
  assert.equal(list.status, 200, list.text);
  assert.equal(typeof list.body.total, "number");
  const found = list.body.data.find((r) => r.project_id === failed);
  assert.equal(found.status, "failed");
  assert.equal(found.attempts, 52);
  assert.match(found.last_error, /gave up/);
  assert.match(found.project_title, /^ship failed/);
  assert.ok(!list.body.data.some((r) => r.project_id === pending));
  const direct = await listFailedThesisShips({ limit: 200, offset: 0 });
  assert.ok(direct.rows.some((r) => String(r.project_id) === failed));

  const overview = await call("GET", "/overview", { query: "range=30d" });
  assert.equal(overview.status, 200, overview.text);
  assert.deepEqual(validate("admin-api-v1#/$defs/overview", overview.body), []);
  assert.ok(overview.body.queues.thesis_ship_failed >= 1);
  const item = overview.body.attention.find((a) => a.key === "thesis_ship_failed");
  assert.equal(item.severity, "urgent");
  assert.equal(item.href, "submissions?status=failed");
  assert.equal(item.count, overview.body.queues.thesis_ship_failed);
});

test("retry requeues a failed ship once and a second retry changes nothing", async () => {
  const id = await ship({ status: "failed", attempts: 52 });
  const first = await call("POST", `/submissions/${id}/retry`, { body: {} });
  assert.equal(first.status, 200, first.text);
  assert.equal(first.body.requeued, true);
  assert.equal(first.body.ship.status, "pending");
  assert.equal(first.body.ship.attempts, 0);
  await db.query("UPDATE thesis_ships SET attempts = 2, last_error = 'x', status = 'sending' WHERE project_id = $1", [id]);
  const second = await call("POST", `/submissions/${id}/retry`, { body: {} });
  assert.equal(second.status, 200, second.text);
  assert.equal(second.body.requeued, false);
  assert.equal(second.body.ship.status, "sending");
  const r = await row(id);
  assert.equal(r.attempts, 2);
  const audit = await db.query("SELECT target FROM admin_log WHERE action = 'thesis.submissions.retry' AND target = $1", [`project:${id}`]);
  assert.equal(audit.rows.length, 2);
});

test("retry refuses bad ids and unknown ships, and the routes are admin only", async () => {
  assert.equal((await call("POST", "/submissions/0123/retry", { body: {} })).status, 404);
  assert.equal((await call("POST", "/submissions/abc/retry", { body: {} })).status, 404);
  const none = await db.query("INSERT INTO projects (slack_id, name, status) VALUES ($1, 'no ship', 'submitted') RETURNING id", [MAKER]);
  assert.equal((await call("POST", `/submissions/${none.rows[0].id}/retry`, { body: {} })).status, 404);
  const id = await ship({ status: "failed" });
  assert.equal((await call("GET", "/submissions/failed", { role: "reviewer" })).status, 403);
  assert.equal((await call("POST", `/submissions/${id}/retry`, { role: "reviewer", body: {} })).status, 403);
  assert.equal((await call("POST", `/submissions/${id}/retry`, { role: "system", body: {} })).status, 403);
  assert.equal((await row(id)).status, "failed");
});

test("capabilities declare the submissions module", async () => {
  const response = await call("GET", "/capabilities");
  assert.deepEqual(response.body.modules.find((m) => m.key === "submissions"), { key: "submissions", actions: ["list", "retry"] });
});

test("MCP list and retry tools, idempotent", async () => {
  const id = await ship({ status: "failed", attempts: 52 });
  const list = adminTools.find((t) => t.name === "list_thesis_failed_ships");
  const retry = adminTools.find((t) => t.name === "retry_thesis_ship");
  assert.ok(list && retry);
  assert.equal(list.minRole, "admin");
  assert.equal(retry.minRole, "admin");
  const listed = await list.run({}, { offset: 0 });
  assert.ok(listed.ships.some((s) => s.projectId === id));
  const first = await retry.run({}, { id });
  assert.equal(first.requeued, true);
  const second = await retry.run({}, { id });
  assert.equal(second.requeued, false);
  assert.equal(second.status, "pending");
});

test("the maker's queue says failed or waiting", async () => {
  const failed = await ship({ status: "failed", attempts: 52 });
  const waiting = await ship({ status: "pending", attempts: 3 });
  const fresh = await ship({ status: "pending", attempts: 0 });
  const { projects } = await adminStore.queueStatus(MAKER);
  assert.equal(projects[failed].thesis.sendState, "failed");
  assert.equal(projects[waiting].thesis.sendState, "waiting");
  assert.equal(projects[fresh].thesis.sendState, undefined);
});

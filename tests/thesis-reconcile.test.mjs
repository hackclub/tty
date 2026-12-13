import "./_db-guard.mjs";
import { ensureSchema } from "./_schema.mjs";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";

for (const file of [".env.local", ".env"]) if (existsSync(file)) process.loadEnvFile(file);
for (const key of ["SLACK_BOT_TOKEN", "SLACK_APP_TOKEN", "HACKATIME_CLIENT_ID", "HACKATIME_CLIENT_SECRET", "UNIFIED_AIRTABLE_API_KEY", "HACKCLUB_CDN_API_KEY"]) delete process.env[key];
process.env.SLACK_SYNC = "off";
process.env.UNIFIED_SYNC = "off";
delete process.env.NODE_ENV;
const SECRET = "tas_test_recon_5nQ8vXr2LwYc1Nf7Hb0sJdK9";
const KEY = "kthrA";
process.env.THESIS_ADMIN_SECRETS = `${KEY}:${SECRET}`;

const { appStore } = await import("../server/app-store.mjs");
const { adminStore } = await import("../server/admin-store.mjs");
const { THESIS_PREFIX, thesisAdminHandler } = await import("../server/thesis/admin-api.mjs");
const { thesisAdminDb } = await import("../server/thesis/admin-db.mjs");
const { sign, validate } = await import("./fixtures/thesis/validate.mjs");

const MAKER = "UFAKETHR01";
let server;
let base;
let db;
let counter = 0;

async function cleanup() {
  await db.query("DELETE FROM projects WHERE slack_id LIKE 'UFAKETHR%'");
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
  await cleanup();
  await new Promise((resolve) => server.close(resolve));
});

const nonce = () => `r${Date.now()}${++counter}${randomBytes(6).toString("hex")}`.padEnd(22, "x");

async function call(path, { query = "", role = "admin" } = {}) {
  const email = "admin-recon@example.com";
  const request = { timestamp: Math.floor(Date.now() / 1000), keyId: KEY, actor: email, actorSlackId: role === "system" ? "" : MAKER, role, pii: false, nonce: nonce(), method: "GET", path: `${THESIS_PREFIX}${path}`, query, idempotencyKey: "", body: "" };
  const out = await fetch(`${base}${request.path}${query ? `?${query}` : ""}`, {
    headers: {
      "x-thesis-key-id": KEY,
      "x-thesis-timestamp": String(request.timestamp),
      "x-thesis-nonce": request.nonce,
      "x-thesis-actor": email,
      "x-thesis-actor-slack-id": request.actorSlackId,
      "x-thesis-role": role,
      "x-thesis-pii": "0",
      "x-thesis-signature": sign(SECRET, request),
    },
  });
  const text = await out.text();
  return { status: out.status, body: text ? JSON.parse(text) : null };
}

async function project({ status, shipId = null, sequence = 0, phase = null, sent = false, ageDays = 0, name }) {
  const { rows } = await db.query(
    `INSERT INTO projects (slack_id, name, description, code_url, status, thesis_ship_id, thesis_sequence, thesis_phase, updated_at)
     VALUES ($1, $2, 'reconcile test', 'https://github.com/tty-tests/reconcile', $3, $4, $5, $6, now() - make_interval(days => $7::int)) RETURNING id`,
    [MAKER, name ?? `recon ${++counter}`, status, shipId, sequence, phase, ageDays],
  );
  const id = rows[0].id;
  if (sent) await db.query("INSERT INTO thesis_ships (project_id, status, ship_id) VALUES ($1, 'sent', $2)", [id, shipId]);
  return String(id);
}

const mine = (body) => body.data.filter((row) => ids.has(row.external_id));
const ids = new Set();
const track = async (spec) => {
  const id = await project(spec);
  ids.add(id);
  return id;
};

test("rows carry only the contract fields and never personal data", async () => {
  const open = await track({ status: "submitted", shipId: "TH-9001", sequence: 3, phase: "review", sent: true });
  const response = await call("/submissions/reconcile", { query: "limit=200" });
  assert.equal(response.status, 200);
  const row = mine(response.body).find((r) => r.external_id === open);
  assert.deepEqual(Object.keys(row).sort(), ["applied_sequence", "decision", "external_id", "phase", "ship_id", "status", "updated_at"]);
  assert.deepEqual(row, { ship_id: "TH-9001", external_id: open, status: "submitted", phase: "review", decision: null, applied_sequence: 3, updated_at: row.updated_at });
  assert.match(row.updated_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  assert.equal(typeof response.body.total, "number");
});

test("open rows are those sent to review, decided rows only within 14 days", async () => {
  const unsent = await track({ status: "submitted", sent: false });
  const decided = await track({ status: "approved", shipId: "TH-9002", sequence: 5, phase: "reviewed" });
  const old = await track({ status: "rejected", shipId: "TH-9003", sequence: 2, ageDays: 20 });
  const building = await track({ status: "building" });
  const noShip = await track({ status: "changes" });
  const response = await call("/submissions/reconcile", { query: "limit=200" });
  const seen = new Map(mine(response.body).map((r) => [r.external_id, r]));
  assert.ok(!seen.has(unsent));
  assert.ok(!seen.has(old));
  assert.ok(!seen.has(building));
  assert.ok(!seen.has(noShip));
  assert.equal(seen.get(decided).decision, "approved");
  assert.equal(seen.get(decided).applied_sequence, 5);
});

test("pages with a cursor and orders by updated_at descending", async () => {
  const first = await call("/submissions/reconcile", { query: "limit=1" });
  assert.equal(first.status, 200);
  assert.equal(first.body.data.length, 1);
  assert.ok(first.body.next_cursor);
  const second = await call("/submissions/reconcile", { query: `limit=1&cursor=${first.body.next_cursor}` });
  assert.equal(second.status, 200);
  assert.notEqual(second.body.data[0].external_id, first.body.data[0].external_id);
  assert.ok(second.body.data[0].updated_at <= first.body.data[0].updated_at);
});

test("reviewer and system roles may read it, bad queries are refused", async () => {
  assert.equal((await call("/submissions/reconcile", { role: "reviewer" })).status, 200);
  assert.equal((await call("/submissions/reconcile", { role: "system" })).status, 200);
  assert.equal((await call("/submissions/reconcile", { query: "bogus=1" })).status, 400);
  assert.equal((await call("/submissions/reconcile", { query: "limit=0" })).status, 400);
});

test("capabilities declare the reconcile module", async () => {
  const response = await call("/capabilities");
  assert.equal(response.body.contract_version, "1.2");
  assert.deepEqual(response.body.modules.find((m) => m.key === "reconcile"), { key: "reconcile", actions: ["list"] });
});

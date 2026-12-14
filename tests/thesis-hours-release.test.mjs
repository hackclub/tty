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
process.env.REVIEW_PROVIDER = "thesis";
process.env.THESIS_INGEST_SECRET = "ingsec_test_ingest_secret_value";
const SECRET = "tas_test_hrsrel_4nQ8vXr2LwYc1Nf7Hb0sJdK";
const KEY = "kthrH";
process.env.THESIS_ADMIN_SECRETS = `${KEY}:${SECRET}`;

const { appStore } = await import("../server/app-store.mjs");
const { adminStore } = await import("../server/admin-store.mjs");
const { adminTools } = await import("../server/mcp/tools/admin.mjs");
const { THESIS_PREFIX, thesisAdminHandler } = await import("../server/thesis/admin-api.mjs");
const { thesisAdminDb } = await import("../server/thesis/admin-db.mjs");
const { sign } = await import("./fixtures/thesis/validate.mjs");

const MAKER = "UFAKEHRH001";
const ADMIN = "UFAKEHRH002";
let server;
let base;
let db;
let counter = 0;

async function cleanup() {
  await db.query("DELETE FROM admin_log WHERE user_slack_id LIKE 'UFAKEHRH%' OR actor_slack_id LIKE 'UFAKEHRH%'");
  await db.query("DELETE FROM user_flags WHERE slack_id LIKE 'UFAKEHRH%'");
  await db.query("DELETE FROM projects WHERE slack_id LIKE 'UFAKEHRH%'");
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

const nonce = () => `h${Date.now()}${++counter}${randomBytes(6).toString("hex")}`.padEnd(22, "x");

async function call(method, path, { query = "", body, role = "admin" } = {}) {
  const payload = body === undefined ? "" : JSON.stringify(body);
  const email = "admin-hrsrel@example.com";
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
  return { status: out.status, body: text ? JSON.parse(text) : null };
}

async function held({ sequence = 5 } = {}) {
  const { rows } = await db.query(
    `INSERT INTO projects (slack_id, name, description, code_url, demo_url, hackatime_projects, status, used_ai, ai_usage, screenshot_url, submitted_at)
     VALUES ($1, $2, 'hours hold test', 'https://github.com/tty-tests/hold', 'https://example.com/app', ARRAY['pocket'], 'submitted', false, '', 'https://example.com/shot.png', now())
     RETURNING id`,
    [MAKER, `hours hold ${++counter}`],
  );
  const id = String(rows[0].id);
  const flag = await db.query("INSERT INTO user_flags (slack_id, note, created_by) VALUES ($1, 'Thesis approved 20h, more than the 8.05h this project tracked or declared', 'thesis') RETURNING id", [MAKER]);
  await db.query("INSERT INTO admin_log (actor_slack_id, actor_name, action, target, user_slack_id, details) VALUES ('thesis', 'Thesis', 'review.t2.held_hours', $1, $2, $3)", [
    `project:${id}`,
    MAKER,
    JSON.stringify({ shipId: "TH-9", sequence, approvedHours: 20, cap: 8.05, flagId: flag.rows[0].id }),
  ]);
  return { id, flagId: flag.rows[0].id };
}

const REASON = "checked the lapse recordings, the hours are real";
const release = (id, reason = REASON, role = "admin") => call("POST", `/projects/${id}/release-hours-hold`, { role, body: { reason } });

test("capabilities declare the release and the hold list", async () => {
  const response = await call("GET", "/capabilities");
  const projects = response.body.modules.find((m) => m.key === "projects");
  assert.ok(projects.actions.includes("release_hours_hold"));
  assert.ok(projects.actions.includes("hours_holds"));
});

test("the hold shows in the list and the overview before release, and not after", async () => {
  const { id } = await held();
  const list = await call("GET", "/projects/hours-holds");
  assert.equal(list.status, 200);
  const found = list.body.data.find((h) => h.project_id === id);
  assert.equal(found.ship_id, "TH-9");
  assert.equal(found.sequence, 5);
  assert.equal(found.approved_hours, 20);
  assert.equal(found.cap_hours, 8.05);
  const overview = await call("GET", "/overview");
  assert.ok(overview.body.attention.some((a) => a.key === "hours_held"));
  assert.equal((await release(id)).status, 200);
  const after = await call("GET", "/projects/hours-holds");
  assert.equal(after.body.data.some((h) => h.project_id === id), false);
});

test("release: reason length, role, missing hold, idempotency, audit and flag", async () => {
  const { id, flagId } = await held();
  assert.equal((await release(id, "short")).status, 400);
  assert.equal((await release(id, "x".repeat(501))).status, 400);
  assert.equal((await release(id, REASON, "reviewer")).status, 403);
  assert.equal((await release(id, REASON, "system")).status, 403);
  const first = await release(id);
  assert.equal(first.status, 200);
  assert.equal(first.body.released, true);
  assert.equal((await db.query("SELECT cleared_at FROM user_flags WHERE id = $1", [flagId])).rows[0].cleared_at !== null, true);
  const second = await release(id);
  assert.equal(second.status, 200);
  assert.equal(second.body.released, false);
  const log = await db.query("SELECT details FROM admin_log WHERE action = 'review.t2.hours_released' AND target = $1", [`project:${id}`]);
  assert.equal(log.rows.length, 1);
  assert.equal(log.rows[0].details.shipId, "TH-9");
  assert.equal(log.rows[0].details.sequence, 5);
  assert.equal(log.rows[0].details.reason, REASON);
  const none = await db.query("INSERT INTO projects (slack_id, name, description, code_url, demo_url, hackatime_projects, status, used_ai, ai_usage, screenshot_url) VALUES ($1, 'no hold', 'x', 'https://github.com/tty-tests/nohold', 'https://example.com', ARRAY['p'], 'submitted', false, '', 'https://example.com/s.png') RETURNING id", [MAKER]);
  assert.equal((await release(none.rows[0].id)).status, 404);
  assert.equal((await release("999999999999")).status, 404);
});

test("MCP tools list and release for an admin", async () => {
  const { id } = await held({ sequence: 8 });
  const list = adminTools.find((t) => t.name === "list_hours_holds");
  const tool = adminTools.find((t) => t.name === "release_hours_hold");
  assert.ok(list && tool);
  assert.equal(list.minRole, "admin");
  assert.equal(tool.minRole, "admin");
  assert.ok((await list.run({}, { offset: 0 })).holds.some((h) => h.projectId === id));
  const out = await tool.run({ slackId: ADMIN, name: "Admin", role: "admin" }, { id, reason: REASON });
  assert.equal(out.released, true);
  assert.equal((await tool.run({ slackId: ADMIN, name: "Admin", role: "admin" }, { id, reason: REASON })).released, false);
  assert.equal((await list.run({}, { offset: 0 })).holds.some((h) => h.projectId === id), false);
});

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
process.env.UNIFIED_SYNC = "off";
delete process.env.NODE_ENV;
const SECRET = "tas_test_rhist_8m2kQ9vXr4LwYc1Nf7Hb0sJd";
const KEY = "kthrA";
process.env.THESIS_ADMIN_SECRETS = `${KEY}:${SECRET}`;

const { appStore } = await import("../server/app-store.mjs");
const { adminStore } = await import("../server/admin-store.mjs");
const { THESIS_PREFIX, thesisAdminHandler } = await import("../server/thesis/admin-api.mjs");
const { thesisAdminDb } = await import("../server/thesis/admin-db.mjs");
const { historyPage } = await import("../server/thesis/modules/review_history.mjs");
const { sign, validate } = await import("./fixtures/thesis/validate.mjs");

const MAKER = "UFAKERHI001";
const SLACK_REVIEWER = "UFAKERHIRV1";
const HCA_REVIEWER = "UFAKERHIRV2";
const PREFIX = "UFAKERHI";

let server;
let base;
let db;
const ids = {};

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/thesis/fixtures/${name}`, import.meta.url), "utf8"));

async function cleanup() {
  await db.query(`DELETE FROM project_reviews WHERE project_id IN (SELECT id FROM projects WHERE slack_id LIKE '${PREFIX}%')`);
  await db.query(`DELETE FROM projects WHERE slack_id LIKE '${PREFIX}%'`);
  await db.query(`DELETE FROM rsvps WHERE slack_id LIKE '${PREFIX}%'`);
  await db.query("DELETE FROM thesis_nonces WHERE key_id = $1", [KEY]);
}

async function makeProject(name, status, cycle = 1) {
  const created = await appStore.createProject(MAKER, {
    name,
    description: `${name} is a terminal app`,
    codeUrl: `https://github.com/tty-tests/${name}`,
    demoUrl: `https://example.com/${name}`,
    hackatimeProjects: [name],
    usedAi: false,
    aiUsage: "",
    screenshotUrl: "https://example.com/s.png",
  });
  await db.query("UPDATE projects SET status = $2, cycle = $3 WHERE id = $1", [created.id, status, cycle]);
  return String(created.id);
}

async function review(projectId, stage, decision, reviewer, cycle, at) {
  const approved = stage === "t2" && decision === "approved";
  await db.query(
    `INSERT INTO project_reviews (project_id, stage, reviewer_slack_id, decision, tracked_hours, approved_hours, checklist, hackatime_ranges, hackatime_user_id,
       technical_notes, deflation_reason, note_to_maker, internal_note, cycle, queued_since, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, '{}', $7, $8, $9, $10, $11, '', $12, NULL, $13)`,
    [
      projectId,
      stage,
      reviewer,
      decision,
      approved ? 5 : null,
      approved ? 4 : null,
      approved ? "alpha 12/1/2026-12/10/2026" : "",
      approved ? "4242" : "",
      approved ? "Custom tokenizer; incremental renderer." : "",
      approved ? "Removed 1h of an abandoned prototype." : "",
      decision === "changes" ? "fix the readme" : "",
      cycle,
      at,
    ],
  );
}

await ensureSchema();

before(async () => {
  db = await adminStore.db();
  await thesisAdminDb();
  await cleanup();
  await db.query("INSERT INTO rsvps (slack_id, name, sub, name_source, name_rule, name_checked_at) VALUES ($1, 'rev.slack', '', 'slack', 'display', now())", [SLACK_REVIEWER]);
  await db.query("INSERT INTO rsvps (slack_id, name, sub, name_source, name_rule, name_checked_at) VALUES ($1, 'Real Legal Name', '', 'hca', 'display', now())", [HCA_REVIEWER]);
  ids.first = await makeProject("rhfirst", "approved", 2);
  await review(ids.first, "t2", "approved", SLACK_REVIEWER, 1, "2026-12-02T10:00:00Z");
  await review(ids.first, "t2", "approved", HCA_REVIEWER, 2, "2026-12-05T10:00:00Z");
  ids.second = await makeProject("rhsecond", "changes");
  await review(ids.second, "t1", "changes", SLACK_REVIEWER, 1, "2026-12-03T10:00:00Z");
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

let counter = 0;
const nonce = () => `r${Date.now()}${++counter}${randomBytes(6).toString("hex")}`.padEnd(22, "x");

async function call(path, { query = "", role = "admin", pii = false } = {}) {
  const email = "admin-rhist@example.com";
  const request = { timestamp: Math.floor(Date.now() / 1000), keyId: KEY, actor: email, actorSlackId: "UFAKERHIAD1", role, pii, nonce: nonce(), method: "GET", path: `${THESIS_PREFIX}${path}`, query, idempotencyKey: "", body: "" };
  const out = await fetch(`${base}${request.path}${query ? `?${query}` : ""}`, {
    headers: {
      "x-thesis-key-id": KEY,
      "x-thesis-timestamp": String(request.timestamp),
      "x-thesis-nonce": request.nonce,
      "x-thesis-actor": email,
      "x-thesis-actor-slack-id": "UFAKERHIAD1",
      "x-thesis-role": role,
      "x-thesis-pii": pii ? "1" : "0",
      "x-thesis-signature": sign(SECRET, request),
    },
  });
  const text = await out.text();
  return { status: out.status, text, body: text ? JSON.parse(text) : null };
}

const mine = (body) => body.records.filter((record) => [ids.first, ids.second].includes(record.external_id));

test("an admin reads every finished version as import records", async () => {
  const response = await call("/review-history", { query: "limit=200" });
  assert.equal(response.status, 200, response.text);
  assert.deepEqual(validate("admin-api-v1#/$defs/reviewHistoryPage", response.body), []);
  const records = mine(response.body);
  assert.deepEqual(records.map((r) => [r.external_id, r.version, r.status.decision]), [
    [ids.first, 1, "approved"],
    [ids.first, 2, "approved"],
    [ids.second, 1, "changes"],
  ]);
  assert.equal(records[0].ship.title, "rhfirst");
  assert.deepEqual(records[0].ship.authors, []);
  assert.equal(records[0].status.review.approved_seconds, 14400);
});

test("pages by cursor, splitting a project's cycles without a gap or a repeat", async () => {
  const seen = [];
  let cursor = null;
  for (let pages = 0; pages < 100; pages++) {
    const response = await call("/review-history", { query: `limit=1${cursor ? `&cursor=${cursor}` : ""}` });
    assert.equal(response.status, 200, response.text);
    assert.ok(response.body.records.length <= 1);
    seen.push(...response.body.records.map((r) => `${r.external_id}:${r.version}`));
    cursor = response.body.next_cursor;
    if (!cursor) break;
  }
  assert.equal(cursor, null);
  assert.equal(new Set(seen).size, seen.length);
  const order = seen.filter((key) => key.startsWith(`${ids.first}:`) || key.startsWith(`${ids.second}:`));
  assert.deepEqual(order, [`${ids.first}:1`, `${ids.first}:2`, `${ids.second}:1`]);
});

test("reviewers are shown by Slack display name only, and a superadmin sees the same", async () => {
  const admin = await call("/review-history", { query: "limit=200" });
  const superadmin = await call("/review-history", { query: "limit=200", role: "superadmin", pii: true });
  assert.equal(superadmin.status, 200, superadmin.text);
  assert.deepEqual(mine(superadmin.body), mine(admin.body));
  const [one, two] = mine(admin.body);
  assert.deepEqual(one.status.stages[0].reviewer, { email: "", slack_id: SLACK_REVIEWER, name: "rev.slack" });
  assert.equal(two.status.stages[0].reviewer.name, "Hack Clubber");
  assert.ok(!admin.text.includes("Real Legal Name"));
  assert.ok(!admin.text.includes(MAKER));
  assert.ok(!/@/.test(admin.text));
});

test("a reviewer and the system role are refused", async () => {
  for (const role of ["reviewer", "system"]) {
    const response = await call("/review-history", { role });
    assert.equal(response.status, 403, role);
    assert.deepEqual(validate("admin-api-v1#/$defs/error", response.body), []);
  }
});

test("a bad limit or cursor is invalid", async () => {
  for (const [query, field] of [["limit=201", "limit"], ["cursor=not-a-cursor", "cursor"], ["cursor=e30", "cursor"], ["extra=1", "extra"]]) {
    const response = await call("/review-history", { query });
    assert.equal(response.status, 400, query);
    assert.equal(response.body.error.field, field);
  }
});

test("seeded projects stay out in production", async () => {
  const seeded = await historyPage(db, { limit: 200, includeFake: true });
  assert.ok(mine(seeded).length > 0);
  const production = await historyPage(db, { limit: 200, includeFake: false });
  assert.equal(mine(production).length, 0);
});

test("capabilities declare the module and the fixture validates", async () => {
  const response = await call("/capabilities");
  assert.equal(response.status, 200, response.text);
  assert.deepEqual(response.body.modules.find((m) => m.key === "review_history"), { key: "review_history", actions: ["list"] });
  const sample = fixture("admin-api/review-history.json");
  assert.deepEqual(validate(sample.schema, sample.body), []);
});

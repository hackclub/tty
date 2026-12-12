import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createServer } from "node:http";

for (const file of [".env.local", ".env"]) if (existsSync(file)) process.loadEnvFile(file);
for (const key of ["SLACK_BOT_TOKEN", "SLACK_APP_TOKEN", "HACKATIME_CLIENT_ID", "HACKATIME_CLIENT_SECRET", "UNIFIED_AIRTABLE_API_KEY"]) delete process.env[key];
process.env.SLACK_SYNC = "off";
process.env.UNIFIED_SYNC = "off";
delete process.env.NODE_ENV;

const { appStore } = await import("../server/app-store.mjs");
const { adminStore } = await import("../server/admin-store.mjs");
const { rsvpStore } = await import("../server/rsvp-store.mjs");
const { CHECKLIST_LABELS, chunkLines, exportHistory, parseRanges, postHistory } = await import("../server/thesis/history.mjs");
const { signIngest } = await import("../server/thesis/ingest.mjs");
const { validate, validateLines } = await import("./fixtures/thesis/validate.mjs");

const run = promisify(execFile);
const SECRET = "ingsec_history_test_secret_value";
const MAKER = "UFAKEHIS001";
const REVIEWER = "UFAKEHISREV";
const PREFIX = "^UFAKEHIS";

let db;
let dir;
const ids = {};

async function cleanup() {
  await db.query(`DELETE FROM project_reviews WHERE project_id IN (SELECT id FROM projects WHERE slack_id ~ '${PREFIX}')`);
  await db.query(`DELETE FROM projects WHERE slack_id ~ '${PREFIX}'`);
  await db.query(`DELETE FROM rsvps WHERE slack_id ~ '${PREFIX}'`);
}

async function makeProject(name, extra = {}) {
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
  await db.query("UPDATE projects SET status = $2, cycle = $3, permanently_rejected = $4 WHERE id = $1", [created.id, extra.status ?? "submitted", extra.cycle ?? 1, extra.permanent ?? false]);
  return String(created.id);
}

async function review(projectId, stage, decision, extra = {}) {
  const defaults = {
    checklist: stage === "t1" && decision === "approved" ? Object.fromEntries(CHECKLIST_LABELS.map((_, i) => [i + 1, true])) : {},
    note: decision === "changes" || decision === "rejected" ? "please fix the readme" : "",
    internal: decision === "reverted" ? "approved by mistake" : "",
  };
  const hours = stage === "t2" && decision === "approved";
  await db.query(
    `INSERT INTO project_reviews (project_id, stage, reviewer_slack_id, decision, tracked_hours, approved_hours, checklist, hackatime_ranges, hackatime_user_id,
       technical_notes, deflation_reason, note_to_maker, internal_note, cycle, queued_since, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
    [
      projectId,
      stage,
      REVIEWER,
      decision,
      hours ? 8.5 : null,
      hours ? 7 : null,
      JSON.stringify(extra.checklist ?? defaults.checklist),
      hours ? "alpha 12/1/2026-12/10/2026, beta 12/2/2026-12/11/2026" : "",
      hours ? "4242" : "",
      hours ? "Custom tokenizer; incremental renderer; plugin loader." : "",
      hours ? "Removed 1.5h of an abandoned prototype." : "",
      extra.note ?? defaults.note,
      extra.internal ?? defaults.internal,
      extra.cycle ?? 1,
      stage === "t1" ? extra.queuedSince ?? "2026-12-01T10:00:00Z" : null,
      extra.at,
    ],
  );
}

before(async () => {
  db = await adminStore.db();
  await rsvpStore.db();
  dir = mkdtempSync(join(tmpdir(), "tty-history-"));
  await cleanup();
  await db.query("INSERT INTO rsvps (slack_id, name, sub) VALUES ($1, 'rev.one', 'x') ON CONFLICT (slack_id) DO NOTHING", [REVIEWER]).catch(async () => {
    await db.query("INSERT INTO rsvps (slack_id, name) VALUES ($1, 'rev.one') ON CONFLICT (slack_id) DO NOTHING", [REVIEWER]);
  });

  ids.approved = await makeProject("approved", { status: "approved" });
  await review(ids.approved, "t1", "approved", { at: "2026-12-02T10:00:00Z" });
  await review(ids.approved, "t2", "approved", { at: "2026-12-03T10:00:00Z" });

  ids.updated = await makeProject("updated", { status: "approved", cycle: 2 });
  await review(ids.updated, "t1", "approved", { at: "2026-12-02T10:00:00Z" });
  await review(ids.updated, "t2", "approved", { at: "2026-12-03T10:00:00Z" });
  await review(ids.updated, "t1", "approved", { cycle: 2, queuedSince: "2026-12-05T10:00:00Z", at: "2026-12-06T10:00:00Z" });
  await review(ids.updated, "t2", "approved", { cycle: 2, at: "2026-12-07T10:00:00Z" });

  ids.changes = await makeProject("changes", { status: "changes" });
  await review(ids.changes, "t1", "changes", { at: "2026-12-02T10:00:00Z" });

  ids.rejected = await makeProject("rejected", { status: "rejected", permanent: true });
  await review(ids.rejected, "t1", "rejected", { at: "2026-12-02T10:00:00Z" });

  ids.t2rejected = await makeProject("t2rejected", { status: "rejected" });
  await review(ids.t2rejected, "t1", "approved", { at: "2026-12-02T10:00:00Z" });
  await review(ids.t2rejected, "t2", "rejected", { at: "2026-12-03T10:00:00Z" });

  ids.reverted = await makeProject("reverted", { status: "submitted" });
  await review(ids.reverted, "t1", "approved", { at: "2026-12-02T10:00:00Z" });
  await review(ids.reverted, "t2", "approved", { at: "2026-12-03T10:00:00Z" });
  await review(ids.reverted, "t2", "reverted", { at: "2026-12-04T10:00:00Z" });

  ids.open = await makeProject("open", { status: "submitted" });
  await review(ids.open, "t1", "approved", { at: "2026-12-02T10:00:00Z" });

  ids.building = await makeProject("building", { status: "building" });
});

after(async () => {
  await cleanup();
  rmSync(dir, { recursive: true, force: true });
});

async function exported(options = { includeFake: true }) {
  const records = [];
  for await (const record of exportHistory(db, options)) records.push(record);
  return records;
}

const find = (records, id, version) => records.find((record) => record.external_id === id && record.version === version);

test("every exported line validates against review-import-v1", async () => {
  const records = await exported();
  const text = records.map((record) => JSON.stringify(record)).join("\n");
  assert.deepEqual(validateLines("review-import-v1", text), []);
  for (const record of records) assert.deepEqual(validate("review-import-v1", record), []);
});

test("one record per finished version, open and building ships are left out", async () => {
  const records = await exported();
  const keys = records.map((record) => `${record.external_id}:${record.version}`).sort();
  const expected = [
    `${ids.approved}:1`,
    `${ids.updated}:1`,
    `${ids.updated}:2`,
    `${ids.changes}:1`,
    `${ids.rejected}:1`,
    `${ids.t2rejected}:1`,
    `${ids.reverted}:1`,
  ].sort();
  assert.deepEqual(keys, expected);
});

test("an approved ship has a t1 block with 16 items and a t2 block with hours and the handbook strings", async () => {
  const record = find(await exported(), ids.approved, 1);
  const [t1, t2] = record.status.stages;
  assert.equal(record.status.phase, "reviewed");
  assert.equal(record.status.decision, "approved");
  assert.equal(record.status.fraud, null);
  assert.equal(t1.checklist.length, 16);
  assert.deepEqual(t1.checklist.map((item) => item.key), CHECKLIST_LABELS.map((_, i) => `item_${i + 1}`));
  assert.ok(t1.checklist.every((item) => item.result === "pass"));
  assert.equal(t1.checklist[0].label, CHECKLIST_LABELS[0]);
  assert.equal(t2.hours.approved_seconds, 25200);
  assert.equal(t2.hours.tracked_seconds, 30600);
  assert.equal(t2.handbook.hackatime_projects, "alpha 12/1/2026-12/10/2026, beta 12/2/2026-12/11/2026");
  assert.equal(t2.handbook.hackatime_user_id, "4242");
  assert.equal(t2.handbook.technical_features, "Custom tokenizer; incremental renderer; plugin loader.");
  assert.equal(t2.handbook.deflation_reason, "Removed 1.5h of an abandoned prototype.");
  assert.deepEqual(t2.justification.hackatime.projects.map((p) => [p.name, p.from, p.to]), [["alpha", "2026-12-01", "2026-12-10"], ["beta", "2026-12-02", "2026-12-11"]]);
  assert.equal(t2.justification.hackatime.user_id, "4242");
  assert.equal(record.status.review.approved_seconds, 25200);
  assert.equal(record.status.review.approved_hours, 7);
  assert.equal(record.status.review.reviewer.slack_id, REVIEWER);
  assert.equal(t1.reviewer.name, "rev.one");
  assert.equal(t1.reviewer.email, "");
});

test("an update cycle is its own version with its own submitted_at", async () => {
  const records = await exported();
  const first = find(records, ids.updated, 1);
  const second = find(records, ids.updated, 2);
  assert.equal(first.submitted_at, "2026-12-01T10:00:00Z");
  assert.equal(second.submitted_at, "2026-12-05T10:00:00Z");
  assert.equal(second.status.updated_at, "2026-12-07T10:00:00Z");
});

test("changes and rejections carry the maker note, permanent only on the permanent project", async () => {
  const records = await exported();
  const changes = find(records, ids.changes, 1);
  assert.equal(changes.status.decision, "changes");
  assert.equal(changes.status.permanent, false);
  assert.equal(changes.status.review.note_to_maker, "please fix the readme");
  assert.ok(changes.status.stages[0].checklist.every((item) => item.result === "na"));
  const permanent = find(records, ids.rejected, 1);
  assert.equal(permanent.status.permanent, true);
  assert.equal(permanent.status.stages[0].permanent, true);
  const t2 = find(records, ids.t2rejected, 1);
  assert.equal(t2.status.decision, "rejected");
  assert.equal(t2.status.permanent, false);
  assert.equal(t2.status.stages.length, 2);
});

test("a reverted approval exports as a reverted phase", async () => {
  const record = find(await exported(), ids.reverted, 1);
  assert.equal(record.status.phase, "reverted");
  assert.equal(record.status.decision, null);
  assert.equal(record.status.review, null);
  assert.equal(record.status.stages[1].decision, "approved");
});

test("no maker or identity data is written", async () => {
  const records = await exported();
  const text = JSON.stringify(records);
  assert.ok(!text.includes("@"));
  assert.ok(!text.includes('"maker"'));
  for (const record of records) {
    assert.deepEqual(record.ship.authors, []);
    for (const stage of record.status.stages) assert.equal(stage.reviewer.email, "");
    assert.deepEqual(Object.keys(record.ship).sort(), ["authors", "demo_url", "description", "hackatime_projects", "repo_url", "thumbnail_url", "title", "track"]);
  }
});

test("seeded projects are skipped unless asked for", async () => {
  assert.equal((await exported({ includeFake: false })).filter((r) => [ids.approved, ids.updated].includes(r.external_id)).length, 0);
  assert.ok((await exported({ includeFake: true })).length >= 7);
});

test("parseRanges reads names and dates, and keeps an unreadable part as a name", () => {
  assert.deepEqual(parseRanges("a 1/2/2026-3/4/2026, odd one"), [
    { name: "a", from: "2026-01-02", to: "2026-03-04", seconds: null },
    { name: "odd one", from: null, to: null, seconds: null },
  ]);
});

test("chunkLines respects the line and byte limits", () => {
  const lines = Array.from({ length: 5 }, (_, i) => `{"n":${i}}`);
  assert.deepEqual(chunkLines(lines, { maxLines: 2 }).map((c) => c.length), [2, 2, 1]);
  assert.deepEqual(chunkLines(lines, { maxBytes: 20 }).map((c) => c.length), [2, 2, 1]);
  assert.throws(() => chunkLines(["x".repeat(30)], { maxBytes: 20 }));
});

test("the script writes a file that validates and the checklist labels match the admin panel", async () => {
  const file = join(dir, "history.ndjson");
  await run("node", ["--import", "./scripts/load-env.mjs", "scripts/thesis-export-reviews.mjs", file, "--include-fake"], { env: { ...process.env, NODE_ENV: "" } });
  const text = readFileSync(file, "utf8");
  assert.deepEqual(validateLines("review-import-v1", text), []);
  assert.ok(text.split("\n").filter(Boolean).length >= 7);
  const source = readFileSync(new URL("../src/admin/lib/review.ts", import.meta.url), "utf8");
  for (const label of CHECKLIST_LABELS) assert.ok(source.includes(`label: "${label}"`), label);
});

test("--post sends signed chunks to /import and totals the answers", async () => {
  const lines = (await exported()).map((record) => JSON.stringify(record));
  const seen = [];
  const stub = createServer((req, res) => {
    const parts = [];
    req.on("data", (part) => parts.push(part));
    req.on("end", () => {
      const body = Buffer.concat(parts).toString("utf8");
      const timestamp = req.headers["x-ari-timestamp"];
      const signed = req.headers["x-ari-signature"] === signIngest(SECRET, timestamp, body);
      const received = body.split("\n").filter(Boolean);
      seen.push({ url: req.url, type: req.headers["content-type"], signed, count: received.length, bytes: Buffer.byteLength(body) });
      const errors = seen.length === 1 ? [{ line: 2, external_id: "x", version: 1, error: "not_final", field: "status.decision" }] : [];
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ imported: received.length - errors.length, skipped: 0, failed: errors.length, errors }));
    });
  });
  await new Promise((resolve) => stub.listen(0, "127.0.0.1", resolve));
  try {
    const config = { url: `http://127.0.0.1:${stub.address().port}/api/ingest/prog`, secret: SECRET, missing: [] };
    const totals = await postHistory(lines, config, { limits: { maxLines: 3 } });
    assert.equal(seen.length, Math.ceil(lines.length / 3));
    assert.ok(seen.every((s) => s.url === "/api/ingest/prog/import" && s.type === "application/x-ndjson" && s.signed && s.count <= 3));
    assert.equal(seen.reduce((n, s) => n + s.count, 0), lines.length);
    assert.equal(totals.imported, lines.length - 1);
    assert.equal(totals.failed, 1);
    assert.equal(totals.errors[0].line, 2);
    await assert.rejects(postHistory(lines, { ...config, secret: "" , missing: ["THESIS_INGEST_SECRET"] }), /not set/);
  } finally {
    await new Promise((resolve) => stub.close(resolve));
  }
});

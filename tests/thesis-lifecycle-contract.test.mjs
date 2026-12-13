import "./_db-guard.mjs";
import { ensureSchema } from "./_schema.mjs";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createHmac } from "node:crypto";
import { createServer } from "node:http";

for (const file of [".env.local", ".env"]) if (existsSync(file)) process.loadEnvFile(file);
for (const key of ["SLACK_BOT_TOKEN", "SLACK_APP_TOKEN", "HACKATIME_CLIENT_ID", "HACKATIME_CLIENT_SECRET", "UNIFIED_AIRTABLE_API_KEY"]) delete process.env[key];
process.env.SLACK_SYNC = "off";
process.env.UNIFIED_SYNC = "off";
delete process.env.NODE_ENV;
process.env.REVIEW_PROVIDER = "thesis";
process.env.THESIS_WEBHOOK_SECRET = "whsec_contract_test";
process.env.ADMIN_SLACK_IDS = "UCONTRCTOWN";

const { adminStore } = await import("../server/admin-store.mjs");
const { appStore } = await import("../server/app-store.mjs");
const { rsvpStore } = await import("../server/rsvp-store.mjs");
const { identityStore } = await import("../server/identity-store.mjs");
const { handleWebhook } = await import("../server/thesis/webhook.mjs");

const LIFECYCLE = new URL("./fixtures/thesis/lifecycle/", import.meta.url);
const SECRET = "whsec_contract_test";
const SHELL_RATE = 6;
const APPROVED_HOURS = 2.5;
const SHELLS = APPROVED_HOURS * SHELL_RATE;

let db;
let server;
let base;
let counter = 0;
let ships = 0;

async function cleanup() {
  const ids = "SELECT id FROM projects WHERE slack_id ~ '^UCONTRCT'";
  await db.query("DELETE FROM thesis_deliveries WHERE delivery_id LIKE 'contract-%'");
  await db.query(`DELETE FROM thesis_ships WHERE project_id IN (${ids})`);
  await db.query(`DELETE FROM unified_pushes WHERE project_id IN (${ids})`);
  await db.query(`DELETE FROM project_reviews WHERE project_id IN (${ids})`);
  await db.query("DELETE FROM admin_log WHERE actor_slack_id ~ '^UCONTRCT' OR user_slack_id ~ '^UCONTRCT'");
  await db.query("DELETE FROM user_flags WHERE slack_id ~ '^UCONTRCT'");
  await db.query("DELETE FROM shell_adjustments WHERE slack_id ~ '^UCONTRCT'");
  await db.query("DELETE FROM orders WHERE slack_id ~ '^UCONTRCT'");
  await db.query("DELETE FROM projects WHERE slack_id ~ '^UCONTRCT'");
  await db.query("DELETE FROM identities WHERE slack_id ~ '^UCONTRCT'");
  await db.query("DELETE FROM rsvps WHERE slack_id ~ '^UCONTRCT'");
}

await ensureSchema();

before(async () => {
  db = await adminStore.db();
  await rsvpStore.db();
  await cleanup();
  server = createServer((req, res) => handleWebhook(req, res));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await cleanup();
  await new Promise((resolve) => server.close(resolve));
});

async function makeProject() {
  const slackId = `UCONTRCT${String(++counter).padStart(3, "0")}`;
  const { rows } = await db.query(
    `INSERT INTO projects (slack_id, name, description, code_url, demo_url, hackatime_projects, status, used_ai, ai_usage, screenshot_url, shell_rate, claimed_hours, submitted_at, review_stage)
     VALUES ($1, $2, 'a small orbital mechanics toy', 'https://github.com/tty-tests/orbit', 'https://example.com/orbit', ARRAY['orbit'], 'submitted', false, '', 'https://example.com/shot.png', $3, 3, now(), 't1')
     RETURNING *`,
    [slackId, `contract ${counter}`, SHELL_RATE],
  );
  await identityStore.save(slackId, { firstName: "Test", lastName: "Maker", email: "maker@example.com", verificationStatus: "verified", yswsEligible: true });
  return rows[0];
}

function manifest(scenario) {
  return JSON.parse(readFileSync(new URL(`${scenario}/manifest.json`, LIFECYCLE), "utf8"));
}

function concrete(scenario, file, project, shipId, minute) {
  const stamp = new Date(Date.UTC(2026, 11, 1, 12, minute)).toISOString();
  return readFileSync(new URL(`${scenario}/${file}`, LIFECYCLE), "utf8")
    .replace(/"external_id": "site-[a-z0-9-]+"/g, `"external_id": "${project.id}"`)
    .replaceAll("TH-<id>", shipId)
    .replaceAll("<timestamp>", stamp)
    .replaceAll('"U0TEST"', `"${project.slack_id}"`);
}

function sign(raw, deliveryId) {
  const timestamp = Math.floor(Date.now() / 1000);
  return { "x-ari-timestamp": String(timestamp), "x-ari-delivery-id": deliveryId, "x-ari-signature": createHmac("sha256", SECRET).update(`${timestamp}.${deliveryId}.${raw}`).digest("hex") };
}

async function post(raw, deliveryId) {
  const res = await fetch(`${base}/api/thesis/webhook`, { method: "POST", headers: { "content-type": "application/json", ...sign(raw, deliveryId) }, body: raw });
  return { status: res.status, body: await res.json().catch(() => null) };
}

async function play(scenario, contract, { stop = Infinity } = {}) {
  const project = await makeProject();
  const shipId = `TH-${++ships}`;
  const results = [];
  let minute = 0;
  for (const entry of manifest(scenario).deliveries.filter((item) => item.contract === contract).sort((a, b) => a.order - b.order)) {
    if (entry.order > stop) break;
    const raw = concrete(scenario, entry.file, project, shipId, minute++);
    const deliveryId = `contract-${project.id}-${entry.order}`;
    results.push({ entry, raw, deliveryId, ...(await post(raw, deliveryId)) });
  }
  return { project, shipId, results };
}

const row = async (id) => (await db.query("SELECT * FROM projects WHERE id = $1", [id])).rows[0];
const pushes = async (id) => (await db.query("SELECT status FROM unified_pushes WHERE project_id = $1", [id])).rows;
const kinds = async (slackId) => (await db.query("SELECT kind, amount FROM shell_adjustments WHERE slack_id = $1", [slackId])).rows;

test("the fixture manifests describe the signature base the receiver verifies", () => {
  for (const scenario of ["happy", "revert_after_approval", "t2_return", "t3_reject"]) {
    const m = manifest(scenario);
    assert.equal(m.secret, SECRET);
    assert.equal(m.signature_base, "<x-ari-timestamp>.<x-ari-delivery-id>.<body>");
  }
});

test("happy (contract 2): stage events are display only, the approval grants hours * shell rate and queues Unified once", async () => {
  const { project, shipId, results } = await play("happy", 2);
  for (const r of results) assert.deepEqual([r.entry.event, r.status, r.body], [r.entry.event, 200, { ok: true }]);

  const final = await row(project.id);
  assert.equal(final.status, "approved");
  assert.equal(Number(final.approved_hours), APPROVED_HOURS);
  assert.equal(Number(final.approved_shells), SHELLS);
  assert.equal(Number(final.approved_hours) * Number(final.shell_rate), SHELLS);
  assert.equal(final.thesis_ship_id, shipId);
  assert.equal(final.thesis_sequence, 7);
  assert.equal((await appStore.balance(project.slack_id)).available, SHELLS);
  assert.equal((await pushes(project.id)).length, 1);
});

test("happy (contract 2): stage events before the approval change no status and credit nothing", async () => {
  const { project, results } = await play("happy", 2, { stop: 7 });
  assert.equal(results.length, 6);
  for (const r of results) assert.equal(r.status, 200);
  const mid = await row(project.id);
  assert.equal(mid.status, "submitted");
  assert.equal(Number(mid.approved_shells), 0);
  assert.equal(mid.thesis_sequence, 6);
  assert.equal((await pushes(project.id)).length, 0);
  assert.deepEqual(await kinds(project.slack_id), []);
});

test("happy: redelivering the approval, same or new delivery id, never credits or queues twice", async () => {
  const { project, results } = await play("happy", 2);
  const approval = results.at(-1);
  assert.deepEqual(await post(approval.raw, approval.deliveryId), { status: 200, body: { ok: true, duplicate: true } });
  const again = await post(approval.raw, `${approval.deliveryId}-again`);
  assert.equal(again.status, 200);
  assert.equal(again.body.ignored, true);
  assert.equal(Number((await row(project.id)).approved_shells), SHELLS);
  assert.equal((await pushes(project.id)).length, 1);
  assert.equal((await appStore.balance(project.slack_id)).available, SHELLS);
});

test("happy (contract 1): review.fraud then review.approved gives the same shells and one Unified push", async () => {
  const { project, shipId, results } = await play("happy", 1);
  assert.deepEqual(results.map((r) => [r.entry.event, r.status]), [["review.fraud", 200], ["review.approved", 200]]);
  const final = await row(project.id);
  assert.equal(final.status, "approved");
  assert.equal(Number(final.approved_shells), SHELLS);
  assert.equal(final.thesis_ship_id, shipId);
  assert.equal((await pushes(project.id)).length, 1);
  const approval = results.at(-1);
  assert.deepEqual(await post(approval.raw, approval.deliveryId), { status: 200, body: { ok: true, duplicate: true } });
  assert.equal((await pushes(project.id)).length, 1);
});

test("revert_after_approval: the revert takes the shells back and cancels the Unified push", async () => {
  for (const contract of [2, 1]) {
    const { project, results } = await play("revert_after_approval", contract);
    for (const r of results) assert.equal(r.status, 200, `${r.entry.event} c${contract}`);
    const final = await row(project.id);
    assert.equal(final.status, "changes");
    assert.equal(Number(final.approved_shells), 0);
    assert.equal(Number(final.approved_hours), 0);
    assert.equal((await appStore.balance(project.slack_id)).available, 0);
    const queued = await pushes(project.id);
    assert.deepEqual(queued, [{ status: "cancelled" }]);
  }
});

test("revert_after_approval: shells are granted at the approval before the revert", async () => {
  const { project } = await play("revert_after_approval", 2, { stop: 9 });
  assert.equal(Number((await row(project.id)).approved_shells), SHELLS);
  assert.equal((await appStore.balance(project.slack_id)).available, SHELLS);
  assert.equal((await pushes(project.id)).length, 1);
});

test("t2_return: the ship goes back to T1 and credits nothing", async () => {
  const { project, results } = await play("t2_return", 2);
  for (const r of results) assert.equal(r.status, 200, r.entry.event);
  const final = await row(project.id);
  assert.equal(final.status, "submitted");
  assert.equal(Number(final.approved_shells), 0);
  assert.equal(Number(final.approved_hours), 0);
  assert.equal((await pushes(project.id)).length, 0);
  assert.deepEqual(await kinds(project.slack_id), []);
  assert.equal((await appStore.balance(project.slack_id)).available, 0);
});

test("t3_reject: the rejection credits nothing and queues nothing", async () => {
  for (const contract of [2, 1]) {
    const { project, results } = await play("t3_reject", contract);
    for (const r of results) assert.equal(r.status, 200, `${r.entry.event} c${contract}`);
    const final = await row(project.id);
    assert.equal(final.status, "rejected", `c${contract}`);
    assert.equal(Number(final.approved_shells), 0);
    assert.equal(Number(final.approved_hours), 0);
    assert.equal((await pushes(project.id)).length, 0);
    assert.deepEqual(await kinds(project.slack_id), []);
    assert.equal((await appStore.balance(project.slack_id)).available, 0);
  }
});

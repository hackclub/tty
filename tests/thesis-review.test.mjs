import "./_db-guard.mjs";
import { ensureSchema } from "./_schema.mjs";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { createHmac } from "node:crypto";
import { createServer } from "node:http";

for (const file of [".env.local", ".env"]) if (existsSync(file)) process.loadEnvFile(file);
for (const key of ["SLACK_BOT_TOKEN", "SLACK_APP_TOKEN", "HACKATIME_CLIENT_ID", "HACKATIME_CLIENT_SECRET", "UNIFIED_AIRTABLE_API_KEY"]) delete process.env[key];
process.env.SLACK_SYNC = "off";
process.env.UNIFIED_SYNC = "off";
delete process.env.NODE_ENV;
process.env.REVIEW_PROVIDER = "thesis";
process.env.THESIS_WEBHOOK_SECRET = "whsec_test_webhook_secret_value";
process.env.THESIS_INGEST_SECRET = "ingsec_test_ingest_secret_value";
process.env.ADMIN_SLACK_IDS = "UFAKETHSOWN";

const { appStore } = await import("../server/app-store.mjs");
const { adminStore } = await import("../server/admin-store.mjs");
const { rsvpStore } = await import("../server/rsvp-store.mjs");
const { identityStore } = await import("../server/identity-store.mjs");
const { setReferralRewards, getReferralRewards } = await import("../server/settings.mjs");
const { additionalJustification, loadFinalReview } = await import("../server/unified.mjs");
const { handleWebhook } = await import("../server/thesis/webhook.mjs");
const { buildShipPayload, shipPayloadProblem, signIngest, signedHeaders, loadShipPayload } = await import("../server/thesis/ingest.mjs");
const { enqueueThesisShip, kickThesisShipWorker } = await import("../server/thesis/ship-queue.mjs");
const { statusAsDelivery, syncOnce } = await import("../server/thesis/status-sync.mjs");
const { toolsFor } = await import("../server/mcp/server.mjs");
const { securityConfigProblems } = await import("../server/keys.mjs");
const { validate } = await import("./fixtures/thesis/validate.mjs");

const FIXTURES = new URL("./fixtures/thesis/review/", import.meta.url);
const fixture = (name) => JSON.parse(readFileSync(new URL(`${name}.json`, FIXTURES), "utf8"));
const WEBHOOK_SECRET = process.env.THESIS_WEBHOOK_SECRET;
const INGEST_SECRET = process.env.THESIS_INGEST_SECRET;

const MAKER = "UFAKETHS001";
const REFERRER = "UFAKETHS002";
const BIG = "UTHSUNI0001";
const REVERTED = "UTHSUNI0002";
const OWNER = { slackId: "UFAKETHSOWN", name: "Test Owner" };
const PREFIX = "UFAKETHS%";

let db;
let server;
let base;
let original;
let delivery = 0;
let counter = 0;

async function cleanup() {
  await db.query("DELETE FROM thesis_deliveries WHERE delivery_id LIKE 'thtest-%'");
  await db.query("DELETE FROM thesis_ships WHERE project_id IN (SELECT id FROM projects WHERE slack_id ~ '^(UFAKETHS|UTHSUNI)')");
  await db.query("DELETE FROM unified_pushes WHERE project_id IN (SELECT id FROM projects WHERE slack_id ~ '^(UFAKETHS|UTHSUNI)')");
  await db.query("DELETE FROM project_reviews WHERE project_id IN (SELECT id FROM projects WHERE slack_id ~ '^(UFAKETHS|UTHSUNI)')");
  await db.query("DELETE FROM admin_log WHERE actor_slack_id ~ '^(UFAKETHS|UTHSUNI)' OR user_slack_id ~ '^(UFAKETHS|UTHSUNI)'");
  await db.query("DELETE FROM user_flags WHERE slack_id ~ '^(UFAKETHS|UTHSUNI)'");
  await db.query("DELETE FROM shell_adjustments WHERE slack_id ~ '^(UFAKETHS|UTHSUNI)'");
  await db.query("DELETE FROM orders WHERE slack_id ~ '^(UFAKETHS|UTHSUNI)'");
  await db.query("DELETE FROM referrals WHERE referred_slack_id ~ '^(UFAKETHS|UTHSUNI)'");
  await db.query("DELETE FROM projects WHERE slack_id ~ '^(UFAKETHS|UTHSUNI)'");
  await db.query("DELETE FROM challenges WHERE slug LIKE 'ufake-th-%'");
  await db.query("DELETE FROM identities WHERE slack_id ~ '^(UFAKETHS|UTHSUNI)'");
  await db.query("DELETE FROM rsvps WHERE slack_id ~ '^(UFAKETHS|UTHSUNI)'");
}

await ensureSchema();

before(async () => {
  db = await adminStore.db();
  await rsvpStore.db();
  original = await getReferralRewards();
  await cleanup();
  server = createServer((req, res) => handleWebhook(req, res));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await setReferralRewards(OWNER, { passive: original.passive, active: original.active }).catch(() => {});
  await cleanup();
  await new Promise((resolve) => server.close(resolve));
});

async function makeProject(extra = {}) {
  const { rows } = await db.query(
    `INSERT INTO projects (slack_id, name, description, code_url, demo_url, hackatime_projects, status, used_ai, ai_usage, screenshot_url, shell_rate, claimed_hours, submitted_at, review_stage,
       challenge_slug, challenge_multiplier, is_update, baseline_hours, baseline_shells, approved_hours, approved_shells, thesis_ship_id)
     VALUES ($1, $2, 'a terminal synth with a renderer', 'https://github.com/tty-tests/thesis', 'https://example.com/app', ARRAY['pocket-synth'], $3, false, '', 'https://example.com/shot.png', $4, 8, now(), 't1',
       $5, $6, $7, $8, $9, $10, $11, $12)
     RETURNING *`,
    [
      extra.slackId ?? MAKER,
      `thesis test ${++counter}`,
      extra.status ?? "submitted",
      extra.shellRate ?? 6,
      extra.challengeSlug ?? null,
      extra.challengeMultiplier ?? null,
      extra.isUpdate ?? false,
      extra.baselineHours ?? 0,
      extra.baselineShells ?? 0,
      extra.approvedHours ?? 0,
      extra.approvedShells ?? 0,
      extra.shipId ?? null,
    ],
  );
  return rows[0];
}

function body(name, project, patch = {}) {
  const out = structuredClone(fixture(name).body);
  out.external_id = String(project.id);
  out.maker = { ...(out.maker ?? {}), slack_id: project.slack_id };
  return Object.assign(out, patch);
}

function sign(raw, id, timestamp = Math.floor(Date.now() / 1000)) {
  return { "x-ari-timestamp": String(timestamp), "x-ari-delivery-id": id, "x-ari-signature": createHmac("sha256", WEBHOOK_SECRET).update(`${timestamp}.${id}.${raw}`).digest("hex") };
}

async function deliver(payload, { id = `thtest-${++delivery}`, headers = null } = {}) {
  const raw = JSON.stringify(payload);
  const res = await fetch(`${base}/api/thesis/webhook`, { method: "POST", headers: { "content-type": "application/json", ...(headers ?? sign(raw, id)) }, body: raw });
  return { status: res.status, body: await res.json().catch(() => null), id };
}

const row = async (id) => (await db.query("SELECT * FROM projects WHERE id = $1", [id])).rows[0];
const adjustments = async (slackId, kind) => (await db.query("SELECT * FROM shell_adjustments WHERE slack_id = $1 AND kind = $2 ORDER BY id", [slackId, kind])).rows;

test("every review fixture validates against the webhook and status schemas", () => {
  const files = readdirSync(FIXTURES).filter((name) => name.endsWith(".json"));
  assert.ok(files.length >= 19);
  for (const file of files) {
    const { schema, body: payload } = JSON.parse(readFileSync(new URL(file, FIXTURES), "utf8"));
    const result = validate(schema, payload);
    assert.equal(result.ok ?? result.valid ?? result.length === 0, true, `${file}: ${JSON.stringify(result)}`);
  }
});

test("signature: good is accepted, bad and stale are refused, the route is closed without a secret", async () => {
  const project = await makeProject();
  const payload = body("v2-t1-decided-approved", project);
  const raw = JSON.stringify(payload);
  const good = await deliver(payload);
  assert.equal(good.status, 200);

  const bad = await deliver(payload, { headers: { ...sign(raw, "thtest-bad"), "x-ari-signature": "0".repeat(64) } });
  assert.equal(bad.status, 401);
  assert.equal(bad.body.error, "invalid_signature");

  const tampered = await deliver(payload, { headers: sign(`${raw} `, "thtest-tamper") });
  assert.equal(tampered.status, 401);

  const stale = await deliver(payload, { id: "thtest-stale", headers: sign(raw, "thtest-stale", Math.floor(Date.now() / 1000) - 400) });
  assert.equal(stale.status, 401);
  assert.equal(stale.body.error, "stale_timestamp");

  const missing = await fetch(`${base}/api/thesis/webhook`, { method: "POST", body: raw });
  assert.equal(missing.status, 401);

  const rows = await db.query("SELECT delivery_id FROM thesis_deliveries WHERE delivery_id IN ('thtest-bad', 'thtest-tamper', 'thtest-stale')");
  assert.equal(rows.rows.length, 0);

  process.env.THESIS_WEBHOOK_SECRET = "";
  assert.equal((await deliver(payload)).status, 404);
  process.env.THESIS_WEBHOOK_SECRET = WEBHOOK_SECRET;
  process.env.REVIEW_PROVIDER = "tty";
  assert.equal((await deliver(payload)).status, 404);
  process.env.REVIEW_PROVIDER = "thesis";
});

test("stage events are display only", async () => {
  const names = ["v2-review-claimed", "v2-review-released", "v2-t1-decided-approved", "v2-t1-decided-rejected-permanent", "v2-fraud-sent", "v2-fraud-scored-passed", "v2-fraud-scored-failed", "v2-t2-decided-approved", "v2-t3-decided-approved", "v2-ship-withdrawn"];
  const project = await makeProject();
  let sequence = 0;
  for (const name of names) {
    const payload = body(name, project, { sequence: ++sequence + 10 });
    const out = await deliver(payload);
    assert.equal(out.status, 200, name);
    assert.equal(out.body.ok, true, name);
    const after = await row(project.id);
    assert.equal(after.status, "submitted", name);
    assert.equal(Number(after.approved_shells), 0, name);
    assert.equal(after.permanently_rejected, false, name);
  }
  const final = await row(project.id);
  assert.equal(final.thesis_sequence, 20);
  assert.equal(final.thesis_ship_id, "TH-42");
  assert.equal(final.thesis_phase, "withdrawn");
  assert.equal((await db.query("SELECT 1 FROM project_reviews WHERE project_id = $1", [project.id])).rows.length, 0);
  assert.equal((await adjustments(MAKER, "challenge")).length, 0);
});

test("a v2 ship.updated for entering t1 sets the display phase and stage only", async () => {
  const project = await makeProject({ shipId: "TH-42" });
  await db.query("UPDATE projects SET thesis_phase = 'processing', thesis_stage = NULL WHERE id = $1", [project.id]);
  const entered = body("v2-review-claimed", project, { event: "ship.updated", sequence: 5, ship_phase: "review", stage: "t1", edited_by: null, changes: [] });
  delete entered.claim;
  delete entered.actor;
  const out = await deliver(entered);
  assert.equal(out.status, 200);
  assert.equal(out.body.ok, true);
  const after = await row(project.id);
  assert.equal(after.thesis_phase, "review");
  assert.equal(after.thesis_stage, "t1");
  assert.equal(after.thesis_sequence, 5);
  assert.equal(after.status, "submitted");
  assert.equal(after.review_stage, project.review_stage);
  assert.equal(Number(after.approved_shells), 0);
  assert.equal(after.permanently_rejected, false);
  assert.equal((await db.query("SELECT 1 FROM project_reviews WHERE project_id = $1", [project.id])).rows.length, 0);
  assert.equal((await adjustments(MAKER, "challenge")).length, 0);
});

test("a delivery id that was applied again answers duplicate and applies nothing twice", async () => {
  const project = await makeProject();
  const payload = body("v2-review-approved", project);
  const first = await deliver(payload, { id: "thtest-dup" });
  assert.deepEqual(first.body, { ok: true });
  const second = await deliver(payload, { id: "thtest-dup" });
  assert.deepEqual(second.body, { ok: true, duplicate: true });
  assert.equal((await db.query("SELECT 1 FROM project_reviews WHERE project_id = $1", [project.id])).rows.length, 1);
  assert.equal(Number((await row(project.id)).approved_shells), 42);
});

test("a delivery that was already settled is answered before any Hackatime call", async () => {
  const { hackatimeStore } = await import("../server/hackatime-store.mjs");
  await db.query("INSERT INTO challenges (slug, title, multiplier, starts_at, ends_at) VALUES ('ufake-th-dedupe', 'Dedupe', 1.5, now() - interval '3 days', now() + interval '3 days') ON CONFLICT DO NOTHING");
  const project = await makeProject({ slackId: "UTHSUNI0003", challengeSlug: "ufake-th-dedupe", challengeMultiplier: 1.5 });
  const payload = body("v2-review-approved", project);
  const real = Object.fromEntries(["get", "connected"].map((name) => [name, hackatimeStore[name]]));
  const env = { HACKATIME_CLIENT_ID: process.env.HACKATIME_CLIENT_ID, HACKATIME_CLIENT_SECRET: process.env.HACKATIME_CLIENT_SECRET };
  process.env.HACKATIME_CLIENT_ID = "ufake-client";
  process.env.HACKATIME_CLIENT_SECRET = "ufake-secret";
  let lookups = 0;
  for (const name of Object.keys(real)) {
    hackatimeStore[name] = async (...args) => {
      lookups += 1;
      return real[name].apply(hackatimeStore, args);
    };
  }
  try {
    for (const status of ["applied", "ignored", "applying"]) {
      const id = `thtest-settled-${status}`;
      await db.query("INSERT INTO thesis_deliveries (delivery_id, event, project_id, status) VALUES ($1, 'review.approved', $2, $3)", [id, project.id, status]);
      const answer = await deliver(payload, { id });
      assert.deepEqual([answer.status, answer.body], [200, { ok: true, duplicate: true }]);
    }
    await db.query("INSERT INTO thesis_deliveries (delivery_id, event, project_id, status) VALUES ('thtest-settled-refused', 'review.approved', $1, 'refused')", [project.id]);
    assert.equal((await deliver(payload, { id: "thtest-settled-refused" })).status, 409);
    assert.equal(lookups, 0);
    assert.equal((await row(project.id)).status, "submitted");

    await db.query("INSERT INTO thesis_deliveries (delivery_id, event, project_id, status) VALUES ('thtest-settled-failed', 'review.approved', $1, 'failed')", [project.id]);
    assert.equal((await deliver(payload, { id: "thtest-settled-failed" })).status, 503);
    assert.ok(lookups > 0);
  } finally {
    Object.assign(hackatimeStore, real);
    for (const [name, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("after a ban is lifted only a held approval's own copies stay refused", async () => {
  const banned = "UFAKETHS010";
  await db.query("INSERT INTO bans (slack_id, reason, banned_by) VALUES ($1, 'testing', $2)", [banned, OWNER.slackId]);
  const project = await makeProject({ slackId: banned, shellRate: 6 });
  const approval = body("v2-review-approved", project);
  assert.equal((await deliver(approval)).status, 409);
  await db.query("DELETE FROM bans WHERE slack_id = $1", [banned]);

  const copy = structuredClone(approval);
  delete copy.sequence;
  const refused = await deliver(copy, { id: "thtest-held-copy" });
  assert.equal(refused.status, 409);
  assert.equal((await db.query("SELECT error FROM thesis_deliveries WHERE delivery_id = 'thtest-held-copy'")).rows[0]?.error, "an approval for this project was held while its maker was banned");
  assert.equal((await row(project.id)).status, "submitted");

  const later = await deliver(body("v2-review-approved", project, { sequence: (approval.sequence ?? 0) + 5 }), { id: "thtest-held-later" });
  assert.equal(later.status, 200);
  assert.equal((await row(project.id)).status, "approved");
});

test("a sequence that is not above the stored one is ignored", async () => {
  const project = await makeProject();
  const high = body("v2-review-claimed", project, { sequence: 9 });
  assert.equal((await deliver(high)).status, 200);
  const lower = body("v2-review-approved", project, { sequence: 7 });
  const out = await deliver(lower);
  assert.deepEqual(out.body, { ok: true, ignored: true });
  assert.equal((await row(project.id)).status, "submitted");
  const equal = await deliver(body("v2-review-approved", project, { sequence: 9 }));
  assert.deepEqual(equal.body, { ok: true, ignored: true });
  const above = await deliver(body("v2-review-approved", project, { sequence: 10 }));
  assert.deepEqual(above.body, { ok: true });
  assert.equal((await row(project.id)).status, "approved");
});

test("approved grants shells at the locked rate, referral rewards, the challenge bonus, queues Unified and writes a review Unified can read", async () => {
  await setReferralRewards(OWNER, { passive: 2, active: 3 });
  await rsvpStore.db();
  await db.query("INSERT INTO challenges (slug, title, multiplier, starts_at, ends_at) VALUES ('ufake-th-launch', 'Launch', 1.5, now() - interval '3 days', now() + interval '3 days') ON CONFLICT DO NOTHING");
  await identityStore.save(BIG, { firstName: "Maker", lastName: "Example", email: "maker@example.com", verificationStatus: "verified", yswsEligible: true });
  await db.query("INSERT INTO referrals (referred_slack_id, referrer_slack_id) VALUES ($1, $2) ON CONFLICT DO NOTHING", [BIG, REFERRER]);
  const project = await makeProject({ slackId: BIG, shellRate: 6, challengeSlug: "ufake-th-launch", challengeMultiplier: 1.5 });
  const payload = body("v2-review-approved", project);
  payload.stages.find((stage) => stage.stage === "t2").hours.challenge_seconds = 10_800;
  payload.stages.find((stage) => stage.stage === "t2").justification.lapse_links = ["https://lapse.hackclub.com/timelapse/a"];
  const out = await deliver(payload);
  assert.deepEqual(out.body, { ok: true });

  const after = await row(project.id);
  assert.equal(after.status, "approved");
  assert.equal(Number(after.approved_hours), 7);
  assert.equal(Number(after.approved_shells), 42);
  assert.equal(Number(after.shell_rate), 6);
  assert.equal(Number(after.tracked_hours), 8.5);
  assert.equal(after.thesis_ship_id, "TH-42");
  assert.equal(after.reviewer_slack_id, "U0REVIEW3");

  const bonus = await adjustments(BIG, "challenge");
  assert.equal(bonus.length, 1);
  assert.equal(Number(bonus[0].amount), 9);
  const rewards = await adjustments(REFERRER, "referral_reward");
  assert.deepEqual(rewards.map((r) => Number(r.amount)).sort(), [2, 3]);
  const balance = await appStore.balance(BIG);
  assert.equal(balance.available, 51);

  const push = await db.query("SELECT status FROM unified_pushes WHERE project_id = $1", [project.id]);
  assert.equal(push.rows.length, 1);
  const review = await loadFinalReview(db, project.id);
  assert.equal(review.approvedHours, 7);
  assert.equal(review.trackedHours, 8.5);
  assert.match(review.technicalNotes, /Web Audio oscillator graph/);
  assert.match(review.deflationReason, /abandoned landing page/);
  assert.equal(review.hackatimeUserId, "4242");
  assert.equal(review.hackatimeRanges, "pocket-synth 12/1/2026-12/12/2026");
  assert.equal(review.reviewedIn, "thesis");
  assert.equal(review.lapseLinks, "https://lapse.hackclub.com/timelapse/a");
  const text = additionalJustification({ projectId: String(project.id), recordKey: "a".repeat(32), approvedHours: 7, trackedHours: 8.5, reviewedAt: review.reviewedAt, reviewedIn: review.reviewedIn, previousHours: null });
  assert.match(text, /Reviewed in Thesis/);
  assert.doesNotMatch(text, /own review panel/);
  assert.match(text, /\[tty push a{32}\]/);

  const logged = await db.query("SELECT details FROM admin_log WHERE action = 'review.t2.approved' AND target = $1", [`project:${project.id}`]);
  assert.equal(logged.rows[0].details.via, "thesis");
});

test("changes sends the project back to the maker with the note", async () => {
  const project = await makeProject();
  const out = await deliver(body("v2-review-changes-t2", project));
  assert.deepEqual(out.body, { ok: true });
  const after = await row(project.id);
  assert.equal(after.status, "changes");
  assert.equal(after.maker_note, "Please add a demo that runs without building from source.");
  assert.equal(after.permanently_rejected, false);
  const review = (await db.query("SELECT decision, stage, reviewer_slack_id FROM project_reviews WHERE project_id = $1", [project.id])).rows[0];
  assert.equal(review.decision, "changes");
  assert.equal(review.reviewer_slack_id, "U0REVIEW2");
});

test("rejected: a permanent rejection can never ship again, a normal one can", async () => {
  const permanent = await makeProject();
  assert.deepEqual((await deliver(body("v2-review-rejected-permanent", permanent))).body, { ok: true });
  const after = await row(permanent.id);
  assert.equal(after.status, "rejected");
  assert.equal(after.permanently_rejected, true);
  await assert.rejects(adminStore.allowReship({ slackId: "UFAKETHSOWN", name: "Owner", role: "admin" }, String(permanent.id)), /permanently/);

  const plain = await makeProject();
  const payload = body("v2-review-rejected-permanent", plain);
  payload.rejection.permanent = false;
  payload.stages[0].permanent = false;
  assert.deepEqual((await deliver(payload)).body, { ok: true });
  const open = await row(plain.id);
  assert.equal(open.status, "rejected");
  assert.equal(open.permanently_rejected, false);
  await adminStore.allowReship({ slackId: "UFAKETHSOWN", name: "Owner", role: "admin" }, String(plain.id));
  assert.equal((await row(plain.id)).status, "changes");

  const approvedBlocked = await makeProject({ status: "approved", approvedHours: 3, approvedShells: 18 });
  await db.query("UPDATE projects SET permanently_rejected = true WHERE id = $1", [approvedBlocked.id]);
  await assert.rejects(appStore.shipUpdate(MAKER, String(approvedBlocked.id), "x".repeat(30), {}), /permanently/);
});

test("rejecting an update restores the approved version and keeps its shells", async () => {
  const project = await makeProject({ isUpdate: true, baselineHours: 3, baselineShells: 18, approvedHours: 3, approvedShells: 18 });
  await db.query("UPDATE projects SET approved_snapshot = jsonb_build_object('name', name, 'description', description, 'code_url', code_url, 'demo_url', demo_url, 'screenshot_url', screenshot_url, 'hackatime_projects', hackatime_projects, 'used_ai', used_ai, 'ai_usage', ai_usage, 'challenge_slug', challenge_slug, 'reviewed_at', now()) WHERE id = $1", [project.id]);
  assert.deepEqual((await deliver(body("v2-review-rejected-permanent", project))).body, { ok: true });
  const after = await row(project.id);
  assert.equal(after.status, "approved");
  assert.equal(Number(after.approved_shells), 18);
  assert.equal(after.is_update, false);
});

test("reverted takes shells back, and with a shortfall still applies it and flags the maker", async () => {
  const project = await makeProject({ slackId: REVERTED, shellRate: 6 });
  await deliver(body("v2-review-approved", project));
  assert.equal(Number((await row(project.id)).approved_shells), 42);

  const clean = body("v2-review-approved", project, { event: "review.reverted", decision: "reverted", sequence: 8 });
  clean.review.audit_note = "approved by mistake";
  assert.deepEqual((await deliver(clean)).body, { ok: true });
  const reverted = await row(project.id);
  assert.equal(reverted.status, "changes");
  assert.equal(reverted.review_stage, null);
  assert.equal(Number(reverted.approved_shells), 0);
  assert.equal(Number(reverted.approved_hours), 0);
  assert.equal((await appStore.balance(REVERTED)).available, 0);
  assert.equal((await db.query("SELECT 1 FROM user_flags WHERE slack_id = $1", [REVERTED])).rows.length, 0);
  assert.equal((await db.query("SELECT status FROM unified_pushes WHERE project_id = $1", [project.id])).rows[0].status, "cancelled");

  const spender = await makeProject({ slackId: "UFAKETHS003", shellRate: 6 });
  await deliver(body("v2-review-approved", spender));
  await db.query("INSERT INTO orders (slack_id, prize, prize_name, quantity, hours, rate, value_cents, status) VALUES ($1, 'ufake', 'ufake prize', 1, 30, 1, 3000, 'pending')", ["UFAKETHS003"]);
  const short = body("v2-review-approved", spender, { event: "review.reverted", decision: "reverted", sequence: 8 });
  assert.deepEqual((await deliver(short)).body, { ok: true });
  const after = await row(spender.id);
  assert.equal(after.status, "changes");
  assert.equal(Number(after.approved_shells), 0);
  const flags = await db.query("SELECT note FROM user_flags WHERE slack_id = $1", ["UFAKETHS003"]);
  assert.equal(flags.rows.length, 1);
  assert.match(flags.rows[0].note, /short/);
  const logged = await db.query("SELECT details FROM admin_log WHERE action = 'review.revert_shortfall' AND user_slack_id = $1", ["UFAKETHS003"]);
  assert.equal(logged.rows.length, 1);
  assert.equal(logged.rows[0].details.shortfall, 30);
});

test("after a revert the maker can ship a new version, which goes to Thesis again", async () => {
  const project = await makeProject({ slackId: "UFAKETHS008", shellRate: 6 });
  await deliver(body("v2-review-approved", project));
  await deliver(body("v2-review-approved", project, { event: "review.reverted", decision: "reverted", sequence: 8 }));
  assert.equal((await row(project.id)).status, "changes");
  await db.query("UPDATE thesis_ships SET status = 'sent', ship_id = 'TH-old' WHERE project_id = $1", [project.id]);
  await appStore.updateProject("UFAKETHS008", project.id, { name: "fixed after revert", description: "a terminal synth with a renderer", codeUrl: "https://github.com/tty-tests/thesis", demoUrl: "https://example.com/app", hackatimeProjects: ["pocket-synth"], usedAi: false, aiUsage: "", screenshotUrl: "https://example.com/shot.png" });
  const shipped = await appStore.setProjectStatus("UFAKETHS008", project.id, "submitted");
  assert.equal(shipped.status, "submitted");
  const queued = (await db.query("SELECT status, ship_id FROM thesis_ships WHERE project_id = $1", [project.id])).rows[0];
  assert.equal(queued.status, "pending");
  assert.equal(queued.ship_id, null);
  assert.equal((await row(project.id)).thesis_sequence, 0);
});

test("requeued puts a rejected project back in review and reverts an approved one", async () => {
  const rejected = await makeProject({ status: "rejected" });
  await db.query("UPDATE projects SET permanently_rejected = true WHERE id = $1", [rejected.id]);
  const requeue = body("v2-review-approved", rejected, { event: "review.requeued", decision: "requeued", sequence: 3 });
  assert.deepEqual((await deliver(requeue)).body, { ok: true });
  const after = await row(rejected.id);
  assert.equal(after.status, "submitted");
  assert.equal(after.review_stage, "t1");
  assert.equal(after.permanently_rejected, false);

  const approved = await makeProject({ slackId: "UFAKETHS004" });
  await deliver(body("v2-review-approved", approved));
  const second = body("v2-review-approved", approved, { event: "review.requeued", decision: "requeued", sequence: 8 });
  assert.deepEqual((await deliver(second)).body, { ok: true });
  const reverted = await row(approved.id);
  assert.equal(reverted.status, "submitted");
  assert.equal(Number(reverted.approved_shells), 0);
});

test("a sequence-less copy is ignored once the project has a stored sequence", async () => {
  const project = await makeProject({ slackId: "UFAKETHS011" });
  assert.equal((await deliver(body("v2-review-claimed", project, { sequence: 3 }))).status, 200);
  const copy = body("v1-review-approved", project);
  assert.equal(copy.sequence, undefined);
  const out = await deliver(copy, { id: "thtest-v1-copy" });
  assert.deepEqual([out.status, out.body], [200, { ok: true, ignored: true }]);
  assert.equal((await db.query("SELECT status FROM thesis_deliveries WHERE delivery_id = 'thtest-v1-copy'")).rows[0]?.status, "ignored");
  assert.equal((await row(project.id)).status, "submitted");
  assert.equal((await deliver(body("v2-review-approved", project, { sequence: 4 }))).status, 200);
  assert.equal((await row(project.id)).status, "approved");
});

test("a v1 body without payload_version or sequence is accepted", async () => {
  const project = await makeProject({ slackId: "UFAKETHS005" });
  const payload = body("v1-review-approved", project);
  assert.equal(payload.payload_version, undefined);
  assert.deepEqual((await deliver(payload)).body, { ok: true });
  const after = await row(project.id);
  assert.equal(after.status, "approved");
  assert.equal(Number(after.approved_hours), 7);
  assert.equal(Number(after.approved_shells), 42);
  const review = await loadFinalReview(db, project.id);
  assert.equal(review.approvedHours, 7);
  assert.equal(review.trackedHours, 7);
});

test("an approval that was not applied answers non-2xx so Thesis retries, an unknown event is still ignored", async () => {
  const project = await makeProject({ slackId: "UFAKETHS006" });
  const wrong = body("v2-review-approved", project);
  wrong.maker.slack_id = "U0SOMEONE";
  const mismatch = await deliver(wrong);
  assert.equal(mismatch.status, 409);
  assert.equal(mismatch.body.error, "maker_mismatch");
  assert.equal((await row(project.id)).status, "submitted");
  const unknown = await deliver(body("v2-review-approved", project, { external_id: "999999999999" }));
  assert.equal(unknown.status, 404);
  assert.equal(unknown.body.error, "unknown_project");
  await db.query("UPDATE projects SET thesis_ship_id = 'TH-1' WHERE id = $1", [project.id]);
  const stale = await deliver(body("v2-review-approved", project, { id: "TH-2" }));
  assert.equal(stale.status, 503);
  assert.equal(stale.body.error, "approval_not_applied");
  assert.equal((await row(project.id)).status, "submitted");
  const strange = await deliver(body("v2-review-approved", project, { event: "something.new" }));
  assert.deepEqual(strange.body, { ok: true, ignored: true });
});

test("an approval for a project that is not in review answers 409, and the same delivery stays refused after a resubmission", async () => {
  const project = await makeProject({ slackId: "UFAKETHS016", status: "changes" });
  const payload = body("v2-review-approved", project);
  const first = await deliver(payload, { id: "thtest-notyet" });
  assert.equal(first.status, 409);
  assert.equal(first.body.error, "approval_not_applied");
  assert.equal((await row(project.id)).status, "changes");
  const failed = await db.query("SELECT status FROM thesis_deliveries WHERE delivery_id = 'thtest-notyet'");
  assert.equal(failed.rows[0].status, "refused");
  await db.query("UPDATE projects SET status = 'submitted' WHERE id = $1", [project.id]);
  const retried = await deliver(payload, { id: "thtest-notyet" });
  assert.equal(retried.status, 409);
  assert.equal((await row(project.id)).status, "submitted");
});

test("an approval without time is refused, and one that can't get challenge hours answers 503 so Thesis retries", async () => {
  await db.query("INSERT INTO challenges (slug, title, multiplier, starts_at, ends_at) VALUES ('ufake-th-none', 'None', 1.5, now() - interval '3 days', now() + interval '3 days') ON CONFLICT DO NOTHING");
  const project = await makeProject({ slackId: "UFAKETHS007", challengeSlug: "ufake-th-none", challengeMultiplier: 1.5 });
  const empty = body("v2-review-approved", project);
  delete empty.review.approved_seconds;
  delete empty.review.approved_minutes;
  delete empty.review.approved_hours;
  assert.equal((await deliver(empty)).status, 422);

  const payload = body("v2-review-approved", project);
  const unavailable = await deliver(payload, { id: "thtest-retry" });
  assert.equal(unavailable.status, 503);
  assert.equal((await row(project.id)).status, "submitted");
  assert.equal((await db.query("SELECT 1 FROM project_reviews WHERE project_id = $1", [project.id])).rows.length, 0);

  payload.stages.find((stage) => stage.stage === "t2").hours.challenge_seconds = 90_000;
  const retried = await deliver(payload, { id: "thtest-retry" });
  assert.equal(retried.status, 200);
  assert.equal((await row(project.id)).status, "approved");
  const bonus = await adjustments("UFAKETHS007", "challenge");
  assert.equal(Number(bonus[0].amount), 21);
});

const lastExternal = (calls) => {
  const post = [...calls].reverse().find((call) => !call.url.includes("/status") && call.body);
  return post ? JSON.parse(post.body).external_id : "";
};

function stub(handler) {
  const calls = [];
  const srv = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const call = { url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString("utf8") };
    calls.push(call);
    const { status, json } = handler(call, calls);
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(json));
  });
  return new Promise((resolve) => srv.listen(0, "127.0.0.1", () => resolve({ calls, url: `http://127.0.0.1:${srv.address().port}/api/ingest/prog`, close: () => new Promise((done) => srv.close(done)) })));
}

async function enqueue(project) {
  await enqueueThesisShip(db, project);
  await db.query("UPDATE thesis_ships SET next_attempt_at = now() WHERE project_id = $1", [project.id]);
  await kickThesisShipWorker();
  return (await db.query("SELECT * FROM thesis_ships WHERE project_id = $1", [project.id])).rows[0];
}

test("the ship payload has every field Thesis requires and is signed", async () => {
  await identityStore.save(MAKER, { firstName: "Maker", lastName: "Example", legalFirstName: "Legal", legalLastName: "Name", email: "maker@example.com", verificationStatus: "verified", yswsEligible: true });
  const project = await makeProject({ challengeSlug: "ufake-th-launch", challengeMultiplier: 1.5 });
  const payload = await loadShipPayload(project);
  assert.equal(shipPayloadProblem(payload), "");
  assert.equal(payload.external_id, String(project.id));
  assert.equal(payload.track, "software");
  assert.equal(payload.maker.slack_id, MAKER);
  assert.equal(payload.maker.email, "maker@example.com");
  assert.equal(payload.maker.name, "Legal Name");
  assert.equal(payload.repo_url, "https://github.com/tty-tests/thesis");
  assert.equal(payload.thumbnail_url, "https://example.com/shot.png");
  assert.deepEqual(payload.hackatime_projects, ["pocket-synth"]);
  assert.equal(payload.is_update, false);
  assert.match(payload.shipped_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  assert.deepEqual(Object.keys(payload.meta).sort(), ["ai_usage", "challenge_multiplier", "challenge_slug", "claimed_hours", "pinned_sha", "pinned_url", "project_id", "shell_rate", "tty_project_id", "used_ai"]);
  assert.equal(payload.meta.project_id, String(project.id));
  assert.equal(payload.meta.shell_rate, 6);
  assert.equal(payload.meta.challenge_multiplier, 1.5);

  const without = buildShipPayload({ project: { ...project, code_url: "", hackatime_projects: [] }, identity: null });
  assert.match(shipPayloadProblem(without), /maker\.email/);
  assert.match(shipPayloadProblem(without), /repo_url/);

  const update = buildShipPayload({ project: { ...project, is_update: true, update_note: "added presets" }, identity: { email: "a@b.c", firstName: "A", lastName: "B" } });
  assert.equal(update.is_update, true);
  assert.equal(update.update_message, "added presets");
  assert.equal(update.maker.name, "A B");

  const out = await stub(() => ({ status: 202, json: { status: "accepted", id: "TH-9" } }));
  process.env.THESIS_INGEST_URL = out.url;
  try {
    const sent = await enqueue(project);
    assert.equal(sent.status, "sent");
    assert.equal(sent.ship_id, "TH-9");
    const call = out.calls[0];
    assert.equal(call.url, "/api/ingest/prog");
    const expected = createHmac("sha256", INGEST_SECRET).update(`${call.headers["x-ari-timestamp"]}.${call.body}`).digest("hex");
    assert.equal(call.headers["x-ari-signature"], expected);
    assert.equal(signIngest(INGEST_SECRET, call.headers["x-ari-timestamp"], call.body), expected);
    assert.equal(JSON.parse(call.body).external_id, String(project.id));
    assert.equal((await row(project.id)).thesis_ship_id, "TH-9");
  } finally {
    await out.close();
  }
});

test("the outbox retries with backoff, then sends, and handles every Thesis answer", async () => {
  await identityStore.save(MAKER, { firstName: "Maker", lastName: "Example", email: "maker@example.com", verificationStatus: "verified", yswsEligible: true });
  let mode = "500";
  const out = await stub((call, calls) => {
    if (call.url.includes("/status")) return { status: 200, json: { id: "TH-12", external_id: lastExternal(calls), version: 1, phase: "processing", decision: null } };
    if (mode === "500") return { status: 500, json: { error: "boom" } };
    if (mode === "ok") return { status: 200, json: { status: "duplicate", id: "TH-11" } };
    if (mode === "queued") return { status: 409, json: { error: "already_queued", id: "TH-12" } };
    if (mode === "perm") return { status: 409, json: { error: "permanently_rejected", id: "TH-13" } };
    return { status: 422, json: { error: "invalid_payload", field: "repo_url" } };
  });
  process.env.THESIS_INGEST_URL = out.url;
  try {
    const project = await makeProject();
    const first = await enqueue(project);
    assert.equal(first.status, "pending");
    assert.equal(first.attempts, 1);
    assert.match(first.last_error, /attempt 1 failed, retrying/);
    const wait = (new Date(first.next_attempt_at).getTime() - Date.now()) / 1000;
    assert.ok(wait > 50 && wait < 70, `first retry in ${wait}s`);

    await db.query("UPDATE thesis_ships SET next_attempt_at = now() WHERE project_id = $1", [project.id]);
    await kickThesisShipWorker();
    const second = (await db.query("SELECT * FROM thesis_ships WHERE project_id = $1", [project.id])).rows[0];
    assert.equal(second.attempts, 2);
    const wait2 = (new Date(second.next_attempt_at).getTime() - Date.now()) / 1000;
    assert.ok(wait2 > 280 && wait2 < 320, `second retry in ${wait2}s`);
    const [one, two] = out.calls;
    assert.notEqual(one.headers["x-ari-timestamp"], two.headers["x-ari-timestamp"]);
    assert.notEqual(one.headers["x-ari-signature"], two.headers["x-ari-signature"]);
    for (const call of [one, two]) assert.equal(call.headers["x-ari-signature"], createHmac("sha256", INGEST_SECRET).update(`${call.headers["x-ari-timestamp"]}.${call.body}`).digest("hex"));

    mode = "ok";
    await db.query("UPDATE thesis_ships SET next_attempt_at = now() WHERE project_id = $1", [project.id]);
    await kickThesisShipWorker();
    const sent = (await db.query("SELECT * FROM thesis_ships WHERE project_id = $1", [project.id])).rows[0];
    assert.equal(sent.status, "sent");
    assert.equal(sent.ship_id, "TH-11");
    assert.ok(sent.sent_at);

    mode = "queued";
    const queued = await enqueue(await makeProject());
    assert.equal(queued.status, "sent");
    assert.equal(queued.ship_id, "TH-12");

    mode = "perm";
    const doomed = await makeProject();
    const refused = await enqueue(doomed);
    assert.equal(refused.status, "failed");
    const dead = await row(doomed.id);
    assert.equal(dead.permanently_rejected, true);
    assert.equal(dead.status, "rejected");

    mode = "422";
    const bad = await enqueue(await makeProject());
    assert.equal(bad.status, "failed");
    assert.match(bad.last_error, /repo_url/);

    mode = "500";
    const exhausted = await makeProject();
    await enqueueThesisShip(db, exhausted);
    await db.query("UPDATE thesis_ships SET attempts = 51, next_attempt_at = now() WHERE project_id = $1", [exhausted.id]);
    await kickThesisShipWorker();
    const gone = (await db.query("SELECT * FROM thesis_ships WHERE project_id = $1", [exhausted.id])).rows[0];
    assert.equal(gone.status, "failed");
    assert.match(gone.last_error, /gave up after 52 attempts/);

    const noIdentity = await makeProject({ slackId: "UFAKETHS008" });
    const incomplete = await enqueue(noIdentity);
    assert.equal(incomplete.status, "failed");
    assert.match(incomplete.last_error, /maker\.email/);
  } finally {
    await out.close();
  }
});

test("already_queued counts as sent only when Thesis's status shows an open ship", async () => {
  await identityStore.save(MAKER, { firstName: "Maker", lastName: "Example", email: "maker@example.com", verificationStatus: "verified", yswsEligible: true });
  let status = { id: "TH-21", version: 1, phase: "review", decision: null };
  let foreign = false;
  const out = await stub((call, calls) => (call.url.includes("/status") ? { status: 200, json: { ...status, external_id: foreign ? "999" : lastExternal(calls) } } : { status: 409, json: { error: "already_queued", id: "TH-21" } }));
  process.env.THESIS_INGEST_URL = out.url;
  try {
    const open = await makeProject();
    const sent = await enqueue(open);
    assert.equal(sent.status, "sent");
    assert.equal(sent.ship_id, "TH-21");
    assert.equal((await row(open.id)).thesis_phase, "review");
    assert.match(out.calls[1].url, /\/status\?id=TH-21&v=2$/);

    foreign = true;
    const other = await enqueue(await makeProject());
    assert.equal(other.status, "pending");
    assert.match(other.last_error, /no open ship/);
    foreign = false;
    status = { id: "TH-21", version: 1, phase: "reviewed", decision: "approved" };
    const closed = await enqueue(await makeProject());
    assert.equal(closed.status, "pending");
    assert.match(closed.last_error, /no open ship/);

    status = { id: "TH-21", version: 1, phase: "withdrawn", decision: null };
    const withdrawn = await enqueue(await makeProject());
    assert.equal(withdrawn.status, "pending");
    assert.equal(withdrawn.sent_at, null);
  } finally {
    await out.close();
  }
});

test("a ship whose project left review is withdrawn from Thesis instead of sent", async () => {
  await identityStore.save(MAKER, { firstName: "Maker", lastName: "Example", email: "maker@example.com", verificationStatus: "verified", yswsEligible: true });
  let answer = { status: 200, json: { status: "withdrawn", id: "TH-31" } };
  const out = await stub(() => answer);
  process.env.THESIS_INGEST_URL = out.url;
  try {
    const left = await makeProject({ status: "changes" });
    const done = await enqueue(left);
    assert.equal(done.status, "failed");
    assert.match(done.last_error, /withdrawn from Thesis/);
    assert.equal(done.ship_id, "TH-31");
    assert.equal(out.calls.length, 1);
    assert.equal(out.calls[0].url, "/api/ingest/prog/withdraw");
    assert.deepEqual(JSON.parse(out.calls[0].body), { external_id: String(left.id) });

    answer = { status: 404, json: { error: "not_queued" } };
    const none = await enqueue(await makeProject({ status: "approved" }));
    assert.equal(none.status, "failed");
    assert.match(none.last_error, /no open ship/);

    answer = { status: 503, json: {} };
    const retry = await enqueue(await makeProject({ status: "changes" }));
    assert.equal(retry.status, "pending");
  } finally {
    await out.close();
  }
});

test("shipping in thesis mode queues the outbox row in the same transaction", async () => {
  const created = await appStore.createProject(MAKER, {
    name: "thesis ship test",
    description: "a terminal app",
    codeUrl: "https://github.com/tty-tests/ship",
    demoUrl: "https://example.com/ship",
    hackatimeProjects: ["ship"],
    usedAi: false,
    aiUsage: "",
    screenshotUrl: "https://example.com/s.png",
  });
  const shipped = await appStore.setProjectStatus(MAKER, created.id, "submitted", { shellRate: 5, claimedHours: 4 });
  assert.equal(shipped.status, "submitted");
  const queued = (await db.query("SELECT * FROM thesis_ships WHERE project_id = $1", [created.id])).rows[0];
  assert.equal(queued.status, "pending");
  assert.equal(queued.cycle, 1);

  const approved = await makeProject({ status: "approved", approvedHours: 3, approvedShells: 15, shellRate: 5 });
  await appStore.shipUpdate(MAKER, String(approved.id), "x".repeat(30), { shellRate: 5, claimedHours: 3 });
  const update = (await db.query("SELECT * FROM thesis_ships WHERE project_id = $1", [approved.id])).rows[0];
  assert.equal(update.status, "pending");
  assert.equal(update.cycle, 2);

  const permanent = await appStore.createProject(MAKER, {
    name: "thesis blocked",
    description: "a terminal app",
    codeUrl: "https://github.com/tty-tests/blocked",
    demoUrl: "https://example.com/blocked",
    hackatimeProjects: ["blocked"],
    usedAi: false,
    aiUsage: "",
    screenshotUrl: "https://example.com/s.png",
  });
  await db.query("UPDATE projects SET permanently_rejected = true WHERE id = $1", [permanent.id]);
  await assert.rejects(appStore.setProjectStatus(MAKER, permanent.id, "submitted", { shellRate: 5 }));
  assert.equal((await db.query("SELECT 1 FROM thesis_ships WHERE project_id = $1", [permanent.id])).rows.length, 0);
});

test("thesis mode refuses decide and claim and hides the review write tools", async () => {
  const admin = { slackId: "UFAKETHSADM", name: "Admin", role: "admin" };
  const project = await makeProject({ slackId: "UFAKETHS009" });
  await assert.rejects(adminStore.decide(admin, String(project.id), { decision: "changes", noteToMaker: "x" }, { appUrl: "http://localhost" }), (err) => err.status === 409 && /Thesis/.test(err.message));
  await assert.rejects(adminStore.claim(admin, String(project.id)), (err) => err.status === 409);
  await assert.rejects(adminStore.claimNext(admin, "t1"), (err) => err.status === 409);

  const actor = { ...admin, scopes: ["tty:read", "tty:write"] };
  const names = new Set(toolsFor(actor).map((tool) => tool.name));
  for (const name of ["claim_review", "claim_next_review", "decide_t1_review", "decide_t2_review", "decide_revert_approval"]) assert.equal(names.has(name), false, name);
  assert.ok(names.has("list_review_queue"));
  assert.ok(names.has("get_review"));

  process.env.REVIEW_PROVIDER = "tty";
  const ttyNames = new Set(toolsFor(actor).map((tool) => tool.name));
  process.env.REVIEW_PROVIDER = "thesis";
  for (const name of ["claim_review", "decide_t2_review"]) assert.equal(ttyNames.has(name), true, name);
});

test("securityConfigProblems reports missing and equal Thesis secrets", () => {
  const base = { SESSION_SECRET: "x".repeat(40), REVIEW_PROVIDER: "thesis", NODE_ENV: "production", IDENTITY_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64") };
  const missing = securityConfigProblems(base).join(" | ");
  for (const name of ["THESIS_INGEST_URL", "THESIS_INGEST_SECRET", "THESIS_WEBHOOK_SECRET"]) assert.match(missing, new RegExp(name));
  const equal = securityConfigProblems({ ...base, THESIS_INGEST_URL: "https://t.example/api/ingest/p", THESIS_INGEST_SECRET: "same", THESIS_WEBHOOK_SECRET: "same" });
  assert.deepEqual(equal, ["THESIS_INGEST_SECRET and THESIS_WEBHOOK_SECRET must be different"]);
  assert.deepEqual(securityConfigProblems({ ...base, THESIS_INGEST_URL: "https://t.example/api/ingest/p", THESIS_INGEST_SECRET: "a", THESIS_WEBHOOK_SECRET: "b" }), []);
  assert.deepEqual(securityConfigProblems({ ...base, REVIEW_PROVIDER: "tty" }), []);
});

test("the maker's queue estimate names the Thesis stage the ship is at", async () => {
  const project = await makeProject({ slackId: "UFAKETHS012" });
  await db.query("UPDATE projects SET thesis_stage = 'fraud', thesis_phase = 'fraud_review' WHERE id = $1", [project.id]);
  const status = await adminStore.queueStatus("UFAKETHS012");
  const shown = status.projects[String(project.id)];
  assert.deepEqual(shown, { stage: "fraud", position: null, waitMinutes: null, thesis: { stage: "fraud review", phase: "fraud review" } });
  await db.query("UPDATE projects SET thesis_stage = 't2', thesis_phase = 'under_review' WHERE id = $1", [project.id]);
  assert.deepEqual((await adminStore.queueStatus("UFAKETHS012")).projects[String(project.id)].thesis, { stage: "final review", phase: "final review" });
});

test("a ship at fraud shows in neither review queue, whatever tty's own stage says", async () => {
  const project = await makeProject({ slackId: "UFAKETHS013" });
  await db.query("UPDATE projects SET review_stage = 't2', thesis_stage = 'fraud', thesis_phase = 'fraud_review' WHERE id = $1", [project.id]);
  const shown = (await adminStore.queueStatus("UFAKETHS013")).projects[String(project.id)];
  assert.equal(shown.stage, "fraud");
  const tabs = async () => {
    const seen = [];
    for (const tab of ["t1", "fraud", "t2"]) {
      const found = await adminStore.reviewQueue("UREVIEWER", { tab, q: String(project.id), offset: 0 });
      if (found.projects.some((p) => p.id === String(project.id))) seen.push(tab);
    }
    return seen;
  };
  assert.deepEqual(await tabs(), ["fraud"]);
  assert.equal((await adminStore.reviewDetail("UREVIEWER", String(project.id), { role: "admin" })).queue.stage, "fraud");
  await db.query("UPDATE projects SET thesis_stage = 't2', thesis_phase = 'under_review' WHERE id = $1", [project.id]);
  const second = (await adminStore.queueStatus("UFAKETHS013")).projects[String(project.id)];
  assert.equal(second.stage, "t2");
  assert.equal(typeof second.position, "number");
  assert.deepEqual(await tabs(), ["t2"]);
});

test("the status poll repairs an open ship's stage after a lost event, without storing the sequence", async () => {
  const project = await makeProject({ slackId: "UFAKETHS015", shipId: "TH-51" });
  await db.query("UPDATE projects SET submitted_at = now() - interval '7 hours', thesis_phase = 'processing', thesis_sequence = 2 WHERE id = $1", [project.id]);
  let status = { id: "TH-51", external_id: String(project.id), version: 1, phase: "fraud_review", stage: "fraud", decision: null, sequence: 3 };
  const out = await stub(() => ({ status: 200, json: status }));
  const config = { url: out.url, secret: INGEST_SECRET, missing: [] };
  try {
    assert.equal((await syncOnce({ config })).repaired, 1);
    let after = await row(project.id);
    assert.deepEqual([after.thesis_phase, after.thesis_stage, after.thesis_sequence, after.status], ["fraud_review", "fraud", 2, "submitted"]);
    assert.equal((await syncOnce({ config })).repaired, 0);

    status = { ...status, phase: "under_review", stage: "t2", sequence: 1 };
    assert.equal((await syncOnce({ config })).repaired, 0);
    status = { ...status, id: "TH-52", sequence: 9 };
    assert.equal((await syncOnce({ config })).repaired, 0);
    after = await row(project.id);
    assert.equal(after.thesis_phase, "fraud_review");
  } finally {
    await out.close();
    await db.query("UPDATE projects SET submitted_at = now() WHERE id = $1", [project.id]);
  }
});

test("the ingest signer matches a hand-computed HMAC and never repeats a signature", () => {
  assert.equal(signIngest("secret", "1700000000", "{\"a\":1}"), createHmac("sha256", "secret").update("1700000000.{\"a\":1}").digest("hex"));
  assert.equal(signIngest("secret", "1700000000", "{\"a\":1}"), "49f24e537407743fa4a0242bb63b94b9a47ee99cbbe071ccd8a22550ae411686");
  const now = Date.now();
  const first = signedHeaders("secret", "{}", now);
  const second = signedHeaders("secret", "{}", now);
  assert.notEqual(first["x-ari-timestamp"], second["x-ari-timestamp"]);
  assert.notEqual(first["x-ari-signature"], second["x-ari-signature"]);
  assert.ok(Math.abs(Number(second["x-ari-timestamp"]) - now / 1000) < 300);
  assert.match(first["x-ari-signature"], /^[0-9a-f]{64}$/);
});

test("the status poll settles a quiet ship through the webhook path and is idempotent", async () => {
  const project = await makeProject({ slackId: "UFAKETHS013", shipId: "TH-42" });
  await db.query("UPDATE projects SET submitted_at = now() - interval '7 hours' WHERE id = $1", [project.id]);
  const fresh = await makeProject({ slackId: "UFAKETHS014", shipId: "TH-43" });
  const status = fixture("status-v2-approved").body;
  status.external_id = String(project.id);
  let reads = 0;
  const out = await stub((call) => {
    reads += 1;
    assert.equal(call.headers.authorization, `Bearer ${INGEST_SECRET}`);
    assert.match(call.url, /^\/api\/ingest\/prog\/status\?id=TH-42&v=2$/);
    return { status: 200, json: status };
  });
  try {
    const config = { url: out.url, secret: INGEST_SECRET, missing: [] };
    assert.equal(statusAsDelivery({ ...status, decision: null }), null);
    assert.equal(statusAsDelivery(status).event, "review.approved");
    const first = await syncOnce({ config });
    assert.equal(first.applied, 1);
    assert.equal(reads, 1);
    const after = await row(project.id);
    assert.equal(after.status, "approved");
    assert.equal(Number(after.approved_shells), 42);
    assert.equal(after.thesis_sequence, 7);
    const delivery = await db.query("SELECT status FROM thesis_deliveries WHERE delivery_id = 'poll:TH-42:7'");
    assert.equal(delivery.rows[0].status, "applied");
    await db.query("DELETE FROM thesis_deliveries WHERE delivery_id = 'poll:TH-42:7'");
    const again = await syncOnce({ config });
    assert.equal(again.checked, 0);
    assert.equal((await row(fresh.id)).status, "submitted");
    await db.query("UPDATE projects SET status = 'submitted', approved_shells = 0, approved_hours = 0 WHERE id = $1", [project.id]);
    await db.query("UPDATE projects SET thesis_sequence = 7 WHERE id = $1", [project.id]);
    const lower = await syncOnce({ config });
    assert.equal(lower.applied, 0);
    assert.equal((await row(project.id)).status, "submitted");
  } finally {
    await out.close();
    await db.query("DELETE FROM thesis_deliveries WHERE delivery_id LIKE 'poll:%'");
  }
});

test("an approval for a banned maker is held and flagged, never credited, queued or refused-then-applied", async () => {
  const banned = "UFAKETHS009";
  await db.query("INSERT INTO bans (slack_id, reason, banned_by) VALUES ($1, 'testing', $2)", [banned, OWNER.slackId]);
  try {
    const project = await makeProject({ slackId: banned, shellRate: 6 });
    const out = await deliver(body("v2-review-approved", project));
    assert.equal(out.status, 409);
    assert.equal(out.body.error, "approval_not_applied");
    const after = await row(project.id);
    assert.equal(after.status, "submitted");
    assert.equal(Number(after.approved_shells), 0);
    assert.equal((await adjustments(banned, "challenge")).length, 0);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM shell_adjustments WHERE slack_id = $1", [banned])).rows[0].n, 0);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM unified_pushes WHERE project_id = $1", [project.id])).rows[0].n, 0);
    const log = await db.query("SELECT 1 FROM admin_log WHERE action = 'review.t2.held_banned' AND user_slack_id = $1", [banned]);
    assert.equal(log.rows.length, 1);
    const flags = await db.query("SELECT note FROM user_flags WHERE slack_id = $1", [banned]);
    assert.equal(flags.rows.length, 1);
    assert.equal((await db.query("SELECT status FROM thesis_deliveries WHERE delivery_id = $1", [out.id])).rows[0].status, "refused");

    await db.query("DELETE FROM bans WHERE slack_id = $1", [banned]);
    const resent = await deliver(body("v2-review-approved", project), { id: "thtest-held-resend" });
    assert.deepEqual(resent.body, { ok: true, ignored: true });
    assert.equal((await row(project.id)).status, "submitted");
    assert.equal((await db.query("SELECT count(*)::int AS n FROM user_flags WHERE slack_id = $1", [banned])).rows[0].n, 1);
    await db.query("INSERT INTO bans (slack_id, reason, banned_by) VALUES ($1, 'testing', $2)", [banned, OWNER.slackId]);

    const rejected = await deliver(body("v2-review-rejected-permanent", project, { sequence: 99 }));
    assert.equal(rejected.status, 200);
    assert.equal((await row(project.id)).status, "rejected");
  } finally {
    await db.query("DELETE FROM bans WHERE slack_id = $1", [banned]);
  }
});

const withTime = (project, time, extra = {}) => {
  const payload = body("v2-review-approved", project, extra);
  delete payload.review.approved_seconds;
  delete payload.review.approved_minutes;
  delete payload.review.approved_hours;
  Object.assign(payload.review, time);
  return payload;
};

const untouched = async (project) => {
  const after = await row(project.id);
  assert.equal(after.status, "submitted");
  assert.equal(Number(after.approved_shells), 0);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM shell_adjustments WHERE slack_id = $1", [project.slack_id])).rows[0].n, 0);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM unified_pushes WHERE project_id = $1", [project.id])).rows[0].n, 0);
};

test("approved time fields that disagree, or are negative, non-numeric or absurd, are refused with a retriable 422", async () => {
  const project = await makeProject({ slackId: "UFAKETHS020" });
  const mixup = await deliver(withTime(project, { approved_seconds: 25200 * 60, approved_minutes: 420, approved_hours: 7 }));
  assert.equal(mixup.status, 422);
  const negative = await deliver(withTime(project, { approved_seconds: -3600, approved_hours: 7 }));
  assert.equal(negative.status, 422);
  const text = await deliver(withTime(project, { approved_seconds: "25200" }));
  assert.equal(text.status, 422);
  const absurd = await deliver(withTime(project, { approved_hours: 1e9 }));
  assert.equal(absurd.status, 422);
  await untouched(project);
  assert.equal((await db.query("SELECT status FROM thesis_deliveries WHERE delivery_id = $1", [mixup.id])).rows[0]?.status ?? "failed", "failed");
  const fine = await deliver(withTime(project, { approved_seconds: 25200, approved_minutes: 420, approved_hours: 7 }));
  assert.equal(fine.status, 200);
  assert.equal(Number((await row(project.id)).approved_hours), 7);
});

test("an approval above the project's declared time is held and flagged, never credited or queued", async () => {
  const project = await makeProject({ slackId: "UFAKETHS021", shellRate: 6 });
  const out = await deliver(withTime(project, { approved_seconds: 120 * 3600, approved_minutes: 7200, approved_hours: 120 }));
  assert.equal(out.status, 409);
  assert.equal(out.body.error, "approval_not_applied");
  await untouched(project);
  const log = await db.query("SELECT details FROM admin_log WHERE action = 'review.t2.held_hours' AND user_slack_id = $1", [project.slack_id]);
  assert.equal(log.rows.length, 1);
  assert.equal(Number(log.rows[0].details.cap), 8.05);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM user_flags WHERE slack_id = $1", [project.slack_id])).rows[0].n, 1);
  assert.equal((await db.query("SELECT status FROM thesis_deliveries WHERE delivery_id = $1", [out.id])).rows[0].status, "refused");

  const again = await deliver(withTime(project, { approved_seconds: 7 * 3600 }), { id: out.id });
  assert.equal(again.status, 409);
  const resent = await deliver(withTime(project, { approved_seconds: 7 * 3600 }), { id: "thtest-held-hours-resend" });
  assert.deepEqual(resent.body, { ok: true, ignored: true });
  await untouched(project);
});

test("a corrected approval with a higher sequence goes through after a held one", async () => {
  const project = await makeProject({ slackId: "UFAKETHS022", shellRate: 6 });
  const held = await deliver(withTime(project, { approved_hours: 70 }, { sequence: 5 }));
  assert.equal(held.status, 409);
  const corrected = await deliver(withTime(project, { approved_hours: 7 }, { sequence: 9 }));
  assert.equal(corrected.status, 200);
  const after = await row(project.id);
  assert.equal(after.status, "approved");
  assert.equal(Number(after.approved_hours), 7);
});

test("an approval above the declared hours during a Hackatime outage asks for a resend instead of holding", async () => {
  const { hackatimeStore } = await import("../server/hackatime-store.mjs");
  const project = await makeProject({ slackId: "UTHSUNI0021" });
  const real = Object.fromEntries(["get", "connected"].map((name) => [name, hackatimeStore[name]]));
  const env = { HACKATIME_CLIENT_ID: process.env.HACKATIME_CLIENT_ID, HACKATIME_CLIENT_SECRET: process.env.HACKATIME_CLIENT_SECRET };
  process.env.HACKATIME_CLIENT_ID = "ufake-client";
  process.env.HACKATIME_CLIENT_SECRET = "ufake-secret";
  for (const name of Object.keys(real)) {
    hackatimeStore[name] = async () => {
      throw new Error("hackatime is down");
    };
  }
  try {
    const out = await deliver(withTime(project, { approved_hours: 20 }));
    assert.equal(out.status, 503);
    await untouched(project);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM admin_log WHERE action = 'review.t2.held_hours' AND user_slack_id = $1", [project.slack_id])).rows[0].n, 0);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM user_flags WHERE slack_id = $1", [project.slack_id])).rows[0].n, 0);
  } finally {
    Object.assign(hackatimeStore, real);
    for (const [name, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("the cap is the declared hours plus 0.05, and an approval right at it passes", async () => {
  const at = await makeProject({ slackId: "UFAKETHS023" });
  assert.equal((await deliver(withTime(at, { approved_hours: 8.05 }))).status, 200);
  const over = await makeProject({ slackId: "UFAKETHS024" });
  assert.equal((await deliver(withTime(over, { approved_hours: 8.1 }))).status, 409);
  await untouched(over);
});

test("an update approval is held above the hours the update declared and passes at or under them", async () => {
  const update = async (slackId, hoursApproved) => {
    const project = await makeProject({ slackId, isUpdate: true, baselineHours: 10, baselineShells: 60, approvedHours: 10, approvedShells: 60 });
    await db.query("UPDATE projects SET claimed_hours = 3 WHERE id = $1", [project.id]);
    return { project, out: await deliver(withTime(project, { approved_hours: hoursApproved })) };
  };
  const over = await update("UFAKETHS025", 13);
  assert.equal(over.out.status, 409);
  const heldRow = await row(over.project.id);
  assert.equal(heldRow.status, "submitted");
  assert.equal(Number(heldRow.approved_shells), 60);
  const ok = await update("UFAKETHS026", 3);
  assert.equal(ok.out.status, 200);
  assert.equal(Number((await row(ok.project.id)).approved_hours), 13);
});

test("an approval with no declared time and no Hackatime answer is held, not uncapped", async () => {
  const project = await makeProject({ slackId: "UFAKETHS027" });
  await db.query("UPDATE projects SET claimed_hours = NULL WHERE id = $1", [project.id]);
  const out = await deliver(withTime(project, { approved_hours: 2 }));
  assert.equal(out.status, 409);
  await untouched(project);
});

test("a signed cap override with a reason credits the hours and is audited", async () => {
  const project = await makeProject({ slackId: "UFAKETHS028", shellRate: 6 });
  const noReason = await deliver(withTime(project, { approved_hours: 20, override_cap: true }));
  assert.equal(noReason.status, 409);
  const other = await makeProject({ slackId: "UFAKETHS029", shellRate: 6 });
  const out = await deliver(withTime(other, { approved_hours: 20, override_cap: true, override_reason: "ten more hours in the lapse recordings" }));
  assert.equal(out.status, 200);
  const after = await row(other.id);
  assert.equal(after.status, "approved");
  assert.equal(Number(after.approved_shells), 120);
  const log = await db.query("SELECT details FROM admin_log WHERE action = 'review.t2.hours_cap_override' AND user_slack_id = $1", [other.slack_id]);
  assert.equal(log.rows.length, 1);
  assert.equal(log.rows[0].details.reason, "ten more hours in the lapse recordings");
});

test("approvalHoursCap uses the larger of the Hackatime total and the declared hours, minus the baseline for updates", async () => {
  const { approvalHoursCap } = await import("../server/thesis/webhook.mjs");
  const ok = (seconds) => ({ status: "ok", totalSeconds: seconds });
  assert.equal(approvalHoursCap({ claimedHours: 8, isUpdate: false, trackedBaseline: 0 }, ok(12 * 3600)), 12.05);
  assert.equal(approvalHoursCap({ claimedHours: 8, isUpdate: false, trackedBaseline: 0 }, ok(3 * 3600)), 8.05);
  assert.equal(approvalHoursCap({ claimedHours: 2, isUpdate: true, trackedBaseline: 10 }, ok(15 * 3600)), 5.05);
  assert.equal(approvalHoursCap({ claimedHours: 4, isUpdate: false, trackedBaseline: 0 }, { status: "failed" }), 4.05);
  assert.equal(approvalHoursCap({ claimedHours: null, isUpdate: false, trackedBaseline: 0 }, { status: "failed" }), null);
});

const { releaseHoursHold, listHoursHolds } = await import("../server/thesis/hours-hold.mjs");
const RELEASER = { slackId: "UFAKETHSADM", name: "Thesis", role: "admin", via: "thesis" };
const REASON = "checked the lapse recordings, the hours are real";

test("a released hours hold applies once when Thesis resends the same sequence, and the flag is cleared", async () => {
  const project = await makeProject({ slackId: "UFAKETHS030", shellRate: 6 });
  const held = await deliver(withTime(project, { approved_hours: 20 }, { sequence: 7 }));
  assert.equal(held.status, 409);
  await untouched(project);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM user_flags WHERE slack_id = $1 AND cleared_at IS NULL", [project.slack_id])).rows[0].n, 1);
  assert.equal((await listHoursHolds()).holds.filter((h) => h.projectId === String(project.id)).length, 1);

  const out = await releaseHoursHold(RELEASER, project.id, REASON);
  assert.equal(out.released, true);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM user_flags WHERE slack_id = $1 AND cleared_at IS NULL", [project.slack_id])).rows[0].n, 0);
  assert.equal((await listHoursHolds()).holds.filter((h) => h.projectId === String(project.id)).length, 0);
  await untouched(project);

  const resent = await deliver(withTime(project, { approved_hours: 20 }, { sequence: 7 }), { id: "thtest-release-resend" });
  assert.equal(resent.status, 200);
  const after = await row(project.id);
  assert.equal(after.status, "approved");
  assert.equal(Number(after.approved_shells), 120);
  const override = await db.query("SELECT details FROM admin_log WHERE action = 'review.t2.hours_cap_override' AND user_slack_id = $1", [project.slack_id]);
  assert.equal(override.rows.length, 1);
  assert.equal(override.rows[0].details.reason, REASON);

  const again = await deliver(withTime(project, { approved_hours: 20 }, { sequence: 7 }), { id: "thtest-release-resend-2" });
  assert.deepEqual(again.body, { ok: true, ignored: true });
  assert.equal(Number((await row(project.id)).approved_shells), 120);
});

test("releasing twice is a no-op success with one hours_released row", async () => {
  const project = await makeProject({ slackId: "UFAKETHS031", shellRate: 6 });
  assert.equal((await deliver(withTime(project, { approved_hours: 20 }, { sequence: 3 }))).status, 409);
  assert.equal((await releaseHoursHold(RELEASER, project.id, REASON)).released, true);
  const second = await releaseHoursHold(RELEASER, project.id, REASON);
  assert.equal(second.released, false);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM admin_log WHERE action = 'review.t2.hours_released' AND user_slack_id = $1", [project.slack_id])).rows[0].n, 1);
  assert.equal((await deliver(withTime(project, { approved_hours: 20 }, { sequence: 3 }), { id: "thtest-release-twice" })).status, 200);
  assert.equal(Number((await row(project.id)).approved_shells), 120);
});

test("releasing needs a real reason and a project with a hold", async () => {
  const project = await makeProject({ slackId: "UFAKETHS032" });
  await assert.rejects(releaseHoursHold(RELEASER, project.id, "short"), { status: 400 });
  await assert.rejects(releaseHoursHold(RELEASER, project.id, REASON), { status: 404 });
});

test("a release never unblocks a ban hold", async () => {
  const slackId = "UFAKETHS033";
  const project = await makeProject({ slackId, shellRate: 6 });
  assert.equal((await deliver(withTime(project, { approved_hours: 20 }, { sequence: 4 }))).status, 409);
  await releaseHoursHold(RELEASER, project.id, REASON);
  await db.query("INSERT INTO bans (slack_id, reason, banned_by) VALUES ($1, 'testing', $2)", [slackId, OWNER.slackId]);
  try {
    const out = await deliver(withTime(project, { approved_hours: 20 }, { sequence: 4 }), { id: "thtest-release-banned" });
    assert.equal(out.status, 409);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM admin_log WHERE action = 'review.t2.held_banned' AND user_slack_id = $1", [slackId])).rows[0].n, 1);
    await untouched(project);
    await db.query("DELETE FROM bans WHERE slack_id = $1", [slackId]);
    const resent = await deliver(withTime(project, { approved_hours: 20 }, { sequence: 4 }), { id: "thtest-release-banned-2" });
    assert.deepEqual(resent.body, { ok: true, ignored: true });
    await untouched(project);
  } finally {
    await db.query("DELETE FROM bans WHERE slack_id = $1", [slackId]);
  }
});

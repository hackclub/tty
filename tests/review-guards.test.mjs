import "./_db-guard.mjs";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";

for (const file of [".env.local", ".env"]) if (existsSync(file)) process.loadEnvFile(file);
for (const key of ["SLACK_BOT_TOKEN", "SLACK_APP_TOKEN", "HACKATIME_CLIENT_ID", "HACKATIME_CLIENT_SECRET", "UNIFIED_AIRTABLE_API_KEY"]) delete process.env[key];
process.env.SLACK_SYNC = "off";
delete process.env.NODE_ENV;

const { appStore } = await import("../server/app-store.mjs");
const { IDENTITY_BLOCKED, adminStore, pushForViewer, trackedHoursCap } = await import("../server/admin-store.mjs");
const { rsvpStore } = await import("../server/rsvp-store.mjs");

const MAKER = "UFAKEFIXDT1";
const REVIEWER = { slackId: "UFAKEFIXDTR", name: "Test Reviewer", role: "reviewer" };
const ADMIN = { slackId: "UFAKEFIXDTA", name: "Test Admin", role: "admin" };

let db;

async function cleanup() {
  await db.query("DELETE FROM bans WHERE slack_id LIKE 'UFAKEFIXDT%'");
  await db.query("DELETE FROM user_flags WHERE slack_id LIKE 'UFAKEFIXDT%'");
  await db.query("DELETE FROM project_reviews WHERE reviewer_slack_id LIKE 'UFAKEFIXDT%'");
  await db.query("DELETE FROM admin_log WHERE actor_slack_id LIKE 'UFAKEFIXDT%' OR user_slack_id LIKE 'UFAKEFIXDT%'");
  await db.query("DELETE FROM shell_adjustments WHERE slack_id LIKE 'UFAKEFIXDT%'");
  await db.query("DELETE FROM orders WHERE slack_id LIKE 'UFAKEFIXDT%'");
  await db.query("DELETE FROM projects WHERE slack_id LIKE 'UFAKEFIXDT%'");
}

before(async () => {
  db = await adminStore.db();
  await rsvpStore.db();
  await cleanup();
});

after(async () => {
  await cleanup();
});

const fields = (name, extra = {}) => ({
  name,
  description: "a terminal app with a renderer",
  codeUrl: "https://github.com/tty-tests/guards",
  demoUrl: "https://example.com/app",
  hackatimeProjects: [],
  usedAi: false,
  aiUsage: "",
  screenshotUrl: "https://tty.hackclub.com/prizes/aseprite.jpg",
  ...extra,
});

const checklist = Object.fromEntries(Array.from({ length: 16 }, (_, i) => [i + 1, true]));
const t2 = (hours) => ({
  stage: "t2",
  decision: "approved",
  trackedHours: hours,
  approvedHours: hours,
  hackatimeRanges: "app 1/1/2026-1/2/2026",
  technicalNotes: "A custom renderer with keyboard navigation, config loading and saved state.",
  justification: "Matches the commit history.",
  noteToMaker: "nice",
  duplicateJustification: "test projects share a repo",
});
const decide = (actor, id, body) => adminStore.decide(actor, id, body, { appUrl: "http://localhost" });
const row = async (id) => (await db.query("SELECT * FROM projects WHERE id = $1", [id])).rows[0];

test("reviewers see no identity reasons in the unified push error, admins see all of it", () => {
  const lastError =
    "not ready for Unified: the maker's Hack Club identity is missing Birthday, Address; the maker's Hack Club identity was last checked on 2026-01-02, over 30 days ago; they need to log in to tty again; the maker's Hack Club identity is not verified (pending); they verify at auth.hackclub.com, then log in to tty again; the maker is over 18 at review, so the final review needs an age justification; description is missing";
  const push = { projectId: "1", status: "failed", attempts: 1, lastError, payload: { secret: true } };
  const reviewer = pushForViewer(push, "reviewer");
  assert.equal(reviewer.lastError, `not ready for Unified: description is missing; ${IDENTITY_BLOCKED}`);
  assert.equal(reviewer.identityBlocked, true);
  assert.equal(reviewer.needsAgeJustification, true);
  assert.equal("payload" in reviewer, false);
  for (const leak of ["over 18", "verified", "pending", "Birthday", "2026-01-02", "auth.hackclub.com"]) assert.equal(reviewer.lastError.includes(leak), false, leak);

  const admin = pushForViewer(push, "admin");
  assert.equal(admin.lastError, lastError);
  assert.equal(admin.needsAgeJustification, true);
  assert.equal("payload" in admin, false);

  const young = pushForViewer({ ...push, lastError: "gave up after 6 attempts: not ready for Unified: the maker is under 13, which Unified never accepts" }, null);
  assert.equal(young.lastError, `gave up after 6 attempts: not ready for Unified: ${IDENTITY_BLOCKED}`);
  assert.equal(young.needsAgeJustification, false);
  const missing = pushForViewer({ ...push, lastError: "not ready for Unified: tty has no Hack Club identity for this maker; they need to log out and log in again; no Hackatime user ID" }, "reviewer");
  assert.equal(missing.lastError, `not ready for Unified: no Hackatime user ID; ${IDENTITY_BLOCKED}`);
  const plain = pushForViewer({ ...push, lastError: "Airtable 422 INVALID_VALUE_FOR_COLUMN" }, "reviewer");
  assert.equal(plain.lastError, "Airtable 422 INVALID_VALUE_FOR_COLUMN");
  assert.equal(plain.identityBlocked, false);
  assert.equal(pushForViewer(null, "reviewer"), null);
});

test("tracked hours are capped at Hackatime time, minus the baseline for updates", () => {
  const hackatime = { status: "ok", totalSeconds: 7.5 * 3600 };
  assert.equal(trackedHoursCap({ isUpdate: false, trackedBaseline: 3 }, hackatime), 7.5);
  assert.equal(trackedHoursCap({ isUpdate: true, trackedBaseline: 3 }, hackatime), 4.5);
  assert.equal(trackedHoursCap({ isUpdate: true, trackedBaseline: 9 }, hackatime), 0);
  for (const status of ["none", "unavailable", "not_connected", "not_configured"]) assert.equal(trackedHoursCap({ isUpdate: false, trackedBaseline: 0 }, { status, totalSeconds: 0 }), null);
  assert.equal(trackedHoursCap({ isUpdate: false, trackedBaseline: 0 }, undefined), null);
});

test("reviewers can't open a project that was never shipped, admins can", async () => {
  const project = await appStore.createProject(MAKER, fields("tstfix-building"));
  await assert.rejects(adminStore.reviewDetail(REVIEWER.slackId, project.id, { role: "reviewer" }), /project not found/);
  await assert.rejects(adminStore.reviewDetail(REVIEWER.slackId, project.id), /project not found/);
  await assert.rejects(adminStore.projectForEvidence(project.id), /project not found/);
  assert.equal((await adminStore.reviewDetail(ADMIN.slackId, project.id, { role: "admin" })).project.id, project.id);
  assert.equal((await adminStore.projectForEvidence(project.id, { unshipped: true })).id, project.id);
  const shipped = await appStore.createProject(MAKER, fields("tstfix-shipped"));
  await appStore.setProjectStatus(MAKER, shipped.id, "submitted", {});
  const detail = await adminStore.reviewDetail(REVIEWER.slackId, shipped.id, { role: "reviewer" });
  assert.equal(detail.maker.projects.some((p) => p.id === project.id), false);
  const adminDetail = await adminStore.reviewDetail(ADMIN.slackId, shipped.id, { role: "admin" });
  assert.equal(adminDetail.maker.projects.some((p) => p.id === project.id), true);
});

test("a T2 approval without Hackatime evidence is for owners only and records that its hours were not capped", async () => {
  const project = await appStore.createProject(MAKER, fields("tstfix-uncapped"));
  await appStore.setProjectStatus(MAKER, project.id, "submitted", { shellRate: 5 });
  await decide(REVIEWER, project.id, { stage: "t1", decision: "approved", checklist });
  await assert.rejects(decide(REVIEWER, project.id, t2(3)), /an owner has to approve it/);
  const owners = process.env.ADMIN_SLACK_IDS;
  process.env.ADMIN_SLACK_IDS = ADMIN.slackId;
  try {
    await decide(ADMIN, project.id, t2(3));
  } finally {
    process.env.ADMIN_SLACK_IDS = owners;
  }
  const log = await db.query("SELECT details FROM admin_log WHERE target = $1 AND action = 'review.t2.approved'", [`project:${project.id}`]);
  assert.equal(log.rows[0].details.hoursUncapped, true);
});

test("a fulfilment note goes only on a fulfilled order that isn't the actor's own", async () => {
  const insert = async (slackId, status) =>
    (await db.query("INSERT INTO orders (slack_id, prize, prize_name, quantity, hours, status) VALUES ($1, 'tstfix', 'Test prize', 1, 5, $2) RETURNING id", [slackId, status])).rows[0].id;
  const pending = await insert(MAKER, "pending");
  await assert.rejects(adminStore.setFulfilmentNote(ADMIN, pending, "GIFT-CODE-0000"), /pending order can't get a note/);
  assert.equal((await db.query("SELECT fulfilment_sealed FROM orders WHERE id = $1", [pending])).rows[0].fulfilment_sealed, null);
  for (const status of ["cancelled", "rejected"]) await assert.rejects(adminStore.setFulfilmentNote(ADMIN, await insert(MAKER, status), "GIFT-CODE-0000"), /can't get a note/);
  const own = await insert(ADMIN.slackId, "fulfilled");
  await assert.rejects(adminStore.setFulfilmentNote(ADMIN, own, "GIFT-CODE-0000"), /your own order/);
  const fulfilled = await insert(MAKER, "fulfilled");
  const saved = await adminStore.setFulfilmentNote(ADMIN, fulfilled, "GIFT-CODE-0000");
  assert.equal(saved.order.fulfilmentNote, "GIFT-CODE-0000");
  const cleared = await adminStore.setFulfilmentNote(ADMIN, pending, "");
  assert.equal(cleared.order.fulfilmentNote, "");
});

test("rejecting an update restores the reviewed fields and keeps the gallery date", async () => {
  const project = await appStore.createProject(MAKER, fields("tstfix-update", { hackatimeProjects: ["tstfix-original"] }));
  await db.query("UPDATE projects SET status = 'approved', approved_hours = 5, approved_shells = 25, shell_rate = 5, reviewed_at = now() - interval '3 days' WHERE id = $1", [project.id]);
  const approved = await row(project.id);
  await appStore.shipUpdate(MAKER, project.id, "added a settings screen", {});
  await decide(REVIEWER, project.id, { stage: "t1", decision: "changes", noteToMaker: "show the new screen", checklist: {} });
  const snapshot = (await row(project.id)).approved_snapshot;
  assert.equal(snapshot.name, "tstfix-update");
  assert.deepEqual(snapshot.hackatime_projects, ["tstfix-original"]);

  await appStore.updateProject(MAKER, project.id, fields("tstfix-swapped", { description: "never reviewed", codeUrl: "https://github.com/tty-tests/swapped", demoUrl: "https://example.com/payload.exe", screenshotUrl: "https://example.com/swap.png", hackatimeProjects: ["tstfix-other"], usedAi: true, aiUsage: "all of it", showInGallery: false }));
  await appStore.setProjectStatus(MAKER, project.id, "submitted", {});
  await decide(REVIEWER, project.id, { stage: "t1", decision: "changes", noteToMaker: "still not it", checklist: {} });
  assert.equal((await row(project.id)).approved_snapshot.name, "tstfix-update");
  await appStore.setProjectStatus(MAKER, project.id, "submitted", {});
  await decide(REVIEWER, project.id, { stage: "t1", decision: "rejected", noteToMaker: "not an update of this project", checklist: {} });

  const after = await row(project.id);
  assert.equal(after.status, "approved");
  assert.equal(after.is_update, false);
  assert.equal(Number(after.approved_shells), 25);
  for (const key of ["name", "description", "code_url", "demo_url", "screenshot_url", "used_ai", "ai_usage", "challenge_slug"]) assert.deepEqual(after[key], approved[key], key);
  assert.equal(after.show_in_gallery, false);
  assert.deepEqual(after.hackatime_projects, ["tstfix-original"]);
  assert.equal(after.reviewed_at.getTime(), approved.reviewed_at.getTime());
  assert.equal(after.approved_snapshot, null);
});

test("an update rejected at T2 without changes keeps the earlier approval date", async () => {
  const project = await appStore.createProject(MAKER, fields("tstfix-update-t2"));
  await db.query("UPDATE projects SET status = 'approved', approved_hours = 5, approved_shells = 25, shell_rate = 5, reviewed_at = now() - interval '5 days' WHERE id = $1", [project.id]);
  const approved = await row(project.id);
  await appStore.shipUpdate(MAKER, project.id, "added a settings screen", {});
  await decide(REVIEWER, project.id, { stage: "t1", decision: "approved", checklist });
  await decide(REVIEWER, project.id, { stage: "t2", decision: "rejected", noteToMaker: "no real progress" });
  const after = await row(project.id);
  assert.equal(after.status, "approved");
  assert.equal(after.reviewed_at.getTime(), approved.reviewed_at.getTime());
  assert.equal(after.name, approved.name);
  assert.equal(after.approved_snapshot, null);
});

test("approving an update after changes keeps the reviewed edits and clears the snapshot", async () => {
  const project = await appStore.createProject(MAKER, fields("tstfix-update-ok"));
  await db.query("UPDATE projects SET status = 'approved', approved_hours = 5, approved_shells = 25, shell_rate = 5, reviewed_at = now() - interval '3 days' WHERE id = $1", [project.id]);
  await appStore.shipUpdate(MAKER, project.id, "added a settings screen", {});
  await decide(REVIEWER, project.id, { stage: "t1", decision: "changes", noteToMaker: "describe the screen", checklist: {} });
  assert.ok((await row(project.id)).approved_snapshot);
  await appStore.updateProject(MAKER, project.id, fields("tstfix-update-ok", { description: "now with a settings screen" }));
  await appStore.setProjectStatus(MAKER, project.id, "submitted", { claimedHours: 2 });
  await decide(REVIEWER, project.id, { stage: "t1", decision: "approved", checklist });
  await decide(REVIEWER, project.id, t2(2));
  const after = await row(project.id);
  assert.equal(after.status, "approved");
  assert.equal(after.description, "now with a settings screen");
  assert.equal(Number(after.approved_hours), 7);
  assert.equal(after.approved_snapshot, null);
});

const unban = (slackId) => db.query("UPDATE bans SET lifted_at = now() WHERE slack_id = $1 AND lifted_at IS NULL", [slackId]);

test("a banned maker's T2 approval, order fulfil and positive grants are refused, everything else still works", async () => {
  const owners = process.env.ADMIN_SLACK_IDS;
  process.env.ADMIN_SLACK_IDS = ADMIN.slackId;
  const banned = "UFAKEFIXDT2";
  try {
    const project = await appStore.createProject(banned, fields("tstfix-banned"));
    await appStore.setProjectStatus(banned, project.id, "submitted", { shellRate: 5 });
    await decide(REVIEWER, project.id, { stage: "t1", decision: "approved", checklist });
    const pending = (await db.query("INSERT INTO orders (slack_id, prize, prize_name, quantity, hours, status) VALUES ($1, 'tstfix', 'Test prize', 1, 5, 'pending') RETURNING id", [banned])).rows[0].id;
    await adminStore.flagUser(ADMIN, banned, "earlier note about this maker");

    await db.query("INSERT INTO shell_adjustments (slack_id, amount, reason, kind, created_by) VALUES ($1, 10, 'seed', 'manual', 'UFAKEFIXDTA')", [banned]);
    const ban = await adminStore.banUser(ADMIN, banned, "testing the ban guard");
    assert.deepEqual(ban.openWork, { pendingOrders: 1, submittedProjects: 1 });

    await assert.rejects(decide(REVIEWER, project.id, t2(3)), /this maker is banned, lift the ban first/);
    assert.equal((await row(project.id)).status, "submitted");
    assert.equal((await db.query("SELECT count(*)::int AS n FROM shell_adjustments WHERE slack_id = $1", [banned])).rows[0].n, 1);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM unified_pushes WHERE project_id = $1", [project.id])).rows[0].n, 0);

    await assert.rejects(adminStore.decideOrder(ADMIN, pending, "fulfil"), /this maker is banned, lift the ban first/);
    assert.equal((await db.query("SELECT status FROM orders WHERE id = $1", [pending])).rows[0].status, "pending");
    await assert.rejects(adminStore.adjustShells(ADMIN, banned, { amount: 5, reason: "goodwill grant" }), /this maker is banned, lift the ban first/);
    await assert.rejects(adminStore.adjustShells(ADMIN, banned, { amount: 5, reason: "goodwill grant", kind: "correction" }), /banned/);

    const refused = await adminStore.decideOrder(ADMIN, pending, "reject", { note: "banned" });
    assert.equal(refused.order.status, "rejected");
    assert.equal(refused.makerFlags.length, 1);
    await adminStore.decideOrder(ADMIN, pending, "reopen");
    await adminStore.decideOrder(ADMIN, pending, "reject", { note: "still banned" });

    const taken = await adminStore.adjustShells(ADMIN, banned, { amount: -4, reason: "taking back shells", kind: "correction" });
    assert.equal(taken.balance.available, 6);

    const rejected = await decide(REVIEWER, project.id, { stage: "t2", decision: "rejected", noteToMaker: "no" });
    assert.equal(rejected.project.status, "rejected");
    assert.equal(rejected.makerFlags[0].note, "earlier note about this maker");

    await unban(banned);
    const open = await appStore.createProject(banned, fields("tstfix-unbanned"));
    await appStore.setProjectStatus(banned, open.id, "submitted", { shellRate: 5 });
    await decide(REVIEWER, open.id, { stage: "t1", decision: "approved", checklist });
    await decide(ADMIN, open.id, t2(3));
    assert.equal((await row(open.id)).status, "approved");
    const granted = await adminStore.adjustShells(ADMIN, banned, { amount: 2, reason: "goodwill grant" });
    assert.equal(granted.adjustment.amount, 2);
  } finally {
    process.env.ADMIN_SLACK_IDS = owners;
    await db.query("DELETE FROM bans WHERE slack_id = 'UFAKEFIXDT2'");
    await db.query("DELETE FROM user_flags WHERE slack_id = 'UFAKEFIXDT2'");
  }
});

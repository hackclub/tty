import "./_db-guard.mjs";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";

for (const key of ["SLACK_BOT_TOKEN", "SLACK_APP_TOKEN", "HACKATIME_CLIENT_ID", "HACKATIME_CLIENT_SECRET", "UNIFIED_AIRTABLE_API_KEY"]) delete process.env[key];
process.env.SLACK_SYNC = "off";
delete process.env.NODE_ENV;

const OWNER = { slackId: "UFAKEADJOWN", name: "Adjust Owner", role: "admin" };
const ADMIN = { slackId: "UFAKEADJADM", name: "Adjust Admin", role: "admin" };
const MAKER = "UFAKEADJMKR";
const STRANGER = "UFAKEADJNOB";
process.env.ADMIN_SLACK_IDS = [process.env.ADMIN_SLACK_IDS, OWNER.slackId].filter(Boolean).join(",");

const { appStore } = await import("../server/app-store.mjs");
const { adminStore } = await import("../server/admin-store.mjs");

let db;

async function cleanup() {
  await db.query("DELETE FROM shell_adjustments WHERE slack_id LIKE 'UFAKEADJ%' OR created_by LIKE 'UFAKEADJ%'");
  await db.query("DELETE FROM admin_log WHERE actor_slack_id LIKE 'UFAKEADJ%'");
  await db.query("DELETE FROM projects WHERE slack_id LIKE 'UFAKEADJ%'");
}

const status = async (promise) => {
  try {
    await promise;
    return 200;
  } catch (err) {
    return err.status ?? 500;
  }
};

before(async () => {
  db = await adminStore.db();
  await cleanup();
  await appStore.createProject(MAKER, { name: "adjust-maker", description: "a terminal app", codeUrl: "https://github.com/tty-tests/adjust", demoUrl: "https://example.com/app", hackatimeProjects: [], usedAi: false, aiUsage: "", screenshotUrl: "https://tty.hackclub.com/prizes/aseprite.jpg" });
});

after(async () => {
  await cleanup();
  await db.end?.().catch(() => {});
});

test("an admin can't adjust their own balance, owner or not", async () => {
  assert.equal(await status(adminStore.adjustShells(ADMIN, ADMIN.slackId, { amount: 5, reason: "self grant" })), 409);
  assert.equal(await status(adminStore.adjustShells(OWNER, OWNER.slackId, { amount: 5, reason: "self grant" })), 409);
  const rows = await db.query("SELECT 1 FROM shell_adjustments WHERE slack_id IN ($1, $2)", [ADMIN.slackId, OWNER.slackId]);
  assert.equal(rows.rowCount, 0);
});

test("a reason is required and must be at least 3 characters", async () => {
  assert.equal(await status(adminStore.adjustShells(OWNER, MAKER, { amount: 5 })), 400);
  assert.equal(await status(adminStore.adjustShells(OWNER, MAKER, { amount: 5, reason: "" })), 400);
  assert.equal(await status(adminStore.adjustShells(OWNER, MAKER, { amount: 5, reason: "  " })), 400);
  assert.equal(await status(adminStore.adjustShells(OWNER, MAKER, { amount: 5, reason: "ab" })), 400);
  assert.equal((await appStore.balance(MAKER)).available, 0);
});

test("amounts must be non-zero numbers with at most 2 decimals and within the limit", async () => {
  for (const amount of [0, 1.005, 0.001, Number.NaN, Infinity, 1001, -1001, "abc", null, undefined]) {
    assert.equal(await status(adminStore.adjustShells(OWNER, MAKER, { amount, reason: "bad amount" })), 400, String(amount));
  }
  assert.equal((await appStore.balance(MAKER)).available, 0);
  const grant = await adminStore.adjustShells(OWNER, MAKER, { amount: 1.25, reason: "two decimals fine" });
  assert.equal(grant.balance.available, 1.25);
  const taken = await adminStore.adjustShells(OWNER, MAKER, { amount: -1.25, reason: "back to zero" });
  assert.equal(taken.balance.available, 0);
});

test("a deduction can't take the balance below zero", async () => {
  assert.equal(await status(adminStore.adjustShells(OWNER, MAKER, { amount: -1, reason: "empty balance" })), 409);
  await adminStore.adjustShells(OWNER, MAKER, { amount: 10, reason: "seed balance" });
  assert.equal(await status(adminStore.adjustShells(OWNER, MAKER, { amount: -10.01, reason: "too much" })), 409);
  assert.equal((await appStore.balance(MAKER)).available, 10);
  const exact = await adminStore.adjustShells(OWNER, MAKER, { amount: -10, reason: "take it all" });
  assert.equal(exact.balance.available, 0);
});

test("an unknown user gets 404 and nothing is written", async () => {
  assert.equal(await status(adminStore.adjustShells(OWNER, STRANGER, { amount: 5, reason: "nobody home" })), 404);
  assert.equal((await db.query("SELECT 1 FROM shell_adjustments WHERE slack_id = $1", [STRANGER])).rowCount, 0);
});

test("owners are uncapped, non-owners can add 200 shells per rolling 24 hours", async () => {
  await db.query("DELETE FROM shell_adjustments WHERE slack_id = $1", [MAKER]);
  const big = await adminStore.adjustShells(OWNER, MAKER, { amount: 600, reason: "owner grant one" });
  assert.equal(big.balance.available, 600);
  const bigger = await adminStore.adjustShells(OWNER, MAKER, { amount: 900, reason: "owner grant two" });
  assert.equal(bigger.balance.available, 1500);
  await db.query("DELETE FROM shell_adjustments WHERE slack_id = $1", [MAKER]);

  assert.equal(await status(adminStore.adjustShells(ADMIN, MAKER, { amount: 201, reason: "over the cap" })), 409);
  assert.equal((await appStore.balance(MAKER)).available, 0);
  assert.equal((await adminStore.adjustShells(ADMIN, MAKER, { amount: 150, reason: "within the cap" })).balance.available, 150);
  assert.equal(await status(adminStore.adjustShells(ADMIN, MAKER, { amount: 60, reason: "just over the cap" })), 409);
  assert.equal((await appStore.balance(MAKER)).available, 150);
  assert.equal((await adminStore.adjustShells(ADMIN, MAKER, { amount: 50, reason: "exactly the cap" })).balance.available, 200);
  assert.equal(await status(adminStore.adjustShells(ADMIN, MAKER, { amount: 0.01, reason: "cap exhausted" })), 409);
});

test("deductions are uncapped for non-owners and don't use up the grant room", async () => {
  const taken = await adminStore.adjustShells(ADMIN, MAKER, { amount: -150, reason: "claw back" });
  assert.equal(taken.balance.available, 50);
  assert.equal(await status(adminStore.adjustShells(ADMIN, MAKER, { amount: 1, reason: "still capped" })), 409);
});

test("the 24 hour window rolls, older grants stop counting", async () => {
  await db.query("UPDATE shell_adjustments SET created_at = now() - interval '25 hours' WHERE created_by = $1", [ADMIN.slackId]);
  const again = await adminStore.adjustShells(ADMIN, MAKER, { amount: 200, reason: "window rolled over" });
  assert.equal(again.balance.available, 250);
});

test("only the manual and correction kinds are accepted", async () => {
  assert.equal(await status(adminStore.adjustShells(OWNER, MAKER, { amount: 1, reason: "wrong kind", kind: "referral_reward" })), 400);
  assert.equal(await status(adminStore.adjustShells(OWNER, MAKER, { amount: 1, reason: "wrong kind", kind: "challenge" })), 400);
  assert.equal((await adminStore.adjustShells(OWNER, MAKER, { amount: 1, reason: "a correction", kind: "correction" })).adjustment.kind, "correction");
});

import "./_db-guard.mjs";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";

for (const file of [".env.local", ".env"]) if (existsSync(file)) process.loadEnvFile(file);
for (const key of ["SLACK_BOT_TOKEN", "SLACK_APP_TOKEN", "HACKATIME_CLIENT_ID", "HACKATIME_CLIENT_SECRET", "UNIFIED_AIRTABLE_API_KEY"]) delete process.env[key];
process.env.SLACK_SYNC = "off";
delete process.env.NODE_ENV;

const { appStore } = await import("../server/app-store.mjs");
const { ACTIVE_REFERRAL_REASON, adminStore, grantReferralReward } = await import("../server/admin-store.mjs");
const { getReferralRewards, setReferralRewards } = await import("../server/settings.mjs");
const { PASSIVE_REASON, grantPassiveReferralReward } = await import("../server/referral-rewards.mjs");
const { referralPassiveMessage } = await import("../server/maker-dm.mjs");
const { identityStore } = await import("../server/identity-store.mjs");
const { requireOwner } = await import("../server/owner.mjs");
const { refreshBans } = await import("../server/bans.mjs");
const { NAME_RULE, rsvpStore } = await import("../server/rsvp-store.mjs");

const REFERRER = "UFAKETRF001";
const VERIFIED = "UFAKETRF002";
const UNVERIFIED = "UFAKETRF003";
const ACTIVE = "UFAKETRF004";
const BANNED_REFERRED = "UFAKETRF005";
const BANNED_REFERRER = "UFAKETRF006";
const OTHER_REFERRED = "UFAKETRF007";
const INELIGIBLE = "UFAKETRF008";
const ADMIN = { slackId: "UFAKETRFADM", name: "Test Admin" };
const NOT_OWNER = { slackId: "UFAKETRFNOP", name: "Nobody" };
const OWNER = { slackId: "UFAKETRFOWN", name: "Test Owner" };
const REVIEWED_BY_REFERRER = "UFAKETRF009";
const SEEDED_IN_PRODUCTION = "UFAKETRF010";

let db;
let original;

async function cleanup() {
  await db.query("DELETE FROM shell_adjustments WHERE slack_id LIKE 'UFAKETRF%' OR ref LIKE '%UFAKETRF%'");
  await db.query("DELETE FROM admin_log WHERE actor_slack_id LIKE 'UFAKETRF%' OR user_slack_id LIKE 'UFAKETRF%'");
  await db.query("DELETE FROM referrals WHERE referred_slack_id LIKE 'UFAKETRF%' OR referrer_slack_id LIKE 'UFAKETRF%'");
  await db.query("DELETE FROM referral_codes WHERE slack_id LIKE 'UFAKETRF%'");
  await db.query("DELETE FROM projects WHERE slack_id LIKE 'UFAKETRF%'");
  await db.query("DELETE FROM bans WHERE slack_id LIKE 'UFAKETRF%'");
  await db.query("DELETE FROM identities WHERE slack_id LIKE 'UFAKETRF%'");
  await db.query("DELETE FROM rsvps WHERE slack_id LIKE 'UFAKETRF%'");
  await refreshBans();
}

const refer = (referred, referrer) => db.query("INSERT INTO referrals (referred_slack_id, referrer_slack_id) VALUES ($1, $2) ON CONFLICT DO NOTHING", [referred, referrer]);
const identify = (slackId, verificationStatus, yswsEligible = true) => identityStore.save(slackId, { verificationStatus, yswsEligible });
const approve = (slackId, hours) =>
  db.query("INSERT INTO projects (slack_id, name, description, status, approved_hours) VALUES ($1, 'tty referral test', 'x', 'approved', $2)", [slackId, hours]);
const adjustments = async (slackId) => (await db.query("SELECT amount, ref, reason FROM shell_adjustments WHERE slack_id = $1 AND kind = 'referral_reward' ORDER BY id", [slackId])).rows;
const activeGrant = (referred) => adminStore.transaction((client) => grantReferralReward(client, referred, ADMIN));

before(async () => {
  db = await adminStore.db();
  await rsvpStore.db();
  original = await getReferralRewards();
  await cleanup();
  process.env.ADMIN_SLACK_IDS = [process.env.ADMIN_SLACK_IDS, OWNER.slackId].filter(Boolean).join(",");
  for (const id of [REFERRER, VERIFIED, UNVERIFIED, ACTIVE, BANNED_REFERRED, BANNED_REFERRER, OTHER_REFERRED, INELIGIBLE]) {
    await db.query("INSERT INTO rsvps (slack_id, name, sub, name_source, name_rule) VALUES ($1, $2, $3, 'slack', $4) ON CONFLICT DO NOTHING", [id, `Test ${id.slice(-3)}`, id, NAME_RULE]);
  }
  await setReferralRewards(OWNER, { passive: 2, active: 10 });
});

after(async () => {
  await setReferralRewards(OWNER, { passive: original.passive, active: original.active });
  await cleanup();
});

test("settings validate amounts and need an owner", async () => {
  assert.throws(() => requireOwner(NOT_OWNER, "set the referral rewards"), /only owners/);
  await assert.rejects(setReferralRewards(NOT_OWNER, { passive: 1 }), /only owners/);
  await assert.rejects(setReferralRewards(undefined, { active: 1 }), /only owners/);
  await assert.rejects(setReferralRewards(OWNER, { passive: -1 }), /0 to 100/);
  await assert.rejects(setReferralRewards(OWNER, { active: 1.234 }), /2 decimals/);
  await assert.rejects(setReferralRewards(OWNER, { active: 101 }), /0 to 100/);
  await assert.rejects(setReferralRewards(OWNER, { active: "abc" }), /0 to 100/);
  await assert.rejects(setReferralRewards(OWNER, {}), /active or a passive/);
  assert.deepEqual(await getReferralRewards(), { passive: 2, active: 10 });
  assert.deepEqual(await setReferralRewards(OWNER, { passive: 3.5 }), { passive: 3.5, active: 10 });
  await setReferralRewards(OWNER, { passive: 2 });
});

test("the old single reward becomes the active reward", async () => {
  const pool = await rsvpStore.db();
  const saved = await pool.query("SELECT key, value FROM app_settings WHERE key IN ('referral_reward', 'referral_reward_active', 'referral_reward_passive')");
  try {
    await pool.query("DELETE FROM app_settings WHERE key IN ('referral_reward_active', 'referral_reward_passive')");
    await pool.query("INSERT INTO app_settings (key, value) VALUES ('referral_reward', '7') ON CONFLICT (key) DO UPDATE SET value = '7'");
    const fresh = await (await import(`../server/settings.mjs?legacy=${Date.now()}`)).getReferralRewards();
    assert.deepEqual(fresh, { active: 7, passive: 0 });
  } finally {
    await pool.query("DELETE FROM app_settings WHERE key IN ('referral_reward', 'referral_reward_active', 'referral_reward_passive')");
    for (const row of saved.rows) await pool.query("INSERT INTO app_settings (key, value) VALUES ($1, $2)", [row.key, row.value]);
    await setReferralRewards(OWNER, { passive: 2, active: 10 });
  }
});

test("passive reward is paid once for a verified referred person", async () => {
  await refer(VERIFIED, REFERRER);
  await identify(VERIFIED, "verified");
  const first = await grantPassiveReferralReward(db, VERIFIED, ADMIN);
  assert.equal(first.slackId, REFERRER);
  assert.equal(first.amount, 2);
  assert.equal(await grantPassiveReferralReward(db, VERIFIED, ADMIN), null);
  const rows = await adjustments(REFERRER);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].ref, `referral-passive:${VERIFIED}`);
  assert.equal(rows[0].reason, "referral reward: someone signed up through your link");
  assert.equal(rows[0].reason, PASSIVE_REASON);
  assert.equal(first.name, "Test 002");
  const dm = referralPassiveMessage({ name: first.name, amount: first.amount, appUrl: "https://tty.example" });
  assert.match(dm, /^Test 002 signed up to tty through your link\. You earned 2 shells/);
  assert.doesNotMatch(dm, /verif|identity/i);
});

test("passive reward reasons and DMs never name a person whose name was stored under the old rules", async () => {
  await refer(UNVERIFIED, REFERRER);
  await db.query("UPDATE rsvps SET name = 'Jane Q Legalname', name_source = NULL, name_rule = NULL WHERE slack_id = $1", [UNVERIFIED]);
  await identify(UNVERIFIED, "verified");
  try {
    const reward = await grantPassiveReferralReward(db, UNVERIFIED, ADMIN);
    assert.equal(reward.name, null);
    const dm = referralPassiveMessage({ name: reward.name, amount: reward.amount, appUrl: "https://tty.example" });
    assert.match(dm, /^Someone signed up to tty through your link\./);
    assert.doesNotMatch(dm, /Legalname|verif|identity/i);
    const reasons = (await adjustments(REFERRER)).map((r) => r.reason);
    assert.ok(reasons.every((reason) => reason === PASSIVE_REASON));
  } finally {
    await db.query("DELETE FROM shell_adjustments WHERE ref = $1", [`referral-passive:${UNVERIFIED}`]);
    await db.query("DELETE FROM referrals WHERE referred_slack_id = $1", [UNVERIFIED]);
    await db.query("UPDATE rsvps SET name = $2, name_source = 'slack', name_rule = $3 WHERE slack_id = $1", [UNVERIFIED, `Test ${UNVERIFIED.slice(-3)}`, NAME_RULE]);
    await identify(UNVERIFIED, "pending");
  }
});

test("passive reward is not paid for unverified, ineligible or unreferred people", async () => {
  await refer(UNVERIFIED, REFERRER);
  await identify(UNVERIFIED, "pending");
  assert.equal(await grantPassiveReferralReward(db, UNVERIFIED, ADMIN), null);
  await refer(INELIGIBLE, REFERRER);
  await identify(INELIGIBLE, "verified", false);
  assert.equal(await grantPassiveReferralReward(db, INELIGIBLE, ADMIN), null);
  assert.equal(await grantPassiveReferralReward(db, "UFAKETRF999", ADMIN), null);
  await identify(UNVERIFIED, "verified");
  assert.equal((await grantPassiveReferralReward(db, UNVERIFIED, ADMIN)).slackId, REFERRER);
});

test("passive reward is not paid for self referrals or banned people", async () => {
  await db.query("INSERT INTO referrals (referred_slack_id, referrer_slack_id) VALUES ($1, $1)", [OTHER_REFERRED]);
  await identify(OTHER_REFERRED, "verified");
  assert.equal(await grantPassiveReferralReward(db, OTHER_REFERRED, ADMIN), null);
  await db.query("DELETE FROM referrals WHERE referred_slack_id = $1", [OTHER_REFERRED]);

  await refer(BANNED_REFERRED, REFERRER);
  await identify(BANNED_REFERRED, "verified");
  await db.query("INSERT INTO bans (slack_id, reason, banned_by) VALUES ($1, 'test', 'UFAKETRFADM')", [BANNED_REFERRED]);
  await refreshBans();
  assert.equal(await grantPassiveReferralReward(db, BANNED_REFERRED, ADMIN), null);

  await refer(OTHER_REFERRED, BANNED_REFERRER);
  await identify(OTHER_REFERRED, "verified");
  await db.query("INSERT INTO bans (slack_id, reason, banned_by) VALUES ($1, 'test', 'UFAKETRFADM')", [BANNED_REFERRER]);
  await refreshBans();
  assert.equal(await grantPassiveReferralReward(db, OTHER_REFERRED, ADMIN), null);
});

test("passive reward stays off at 0", async () => {
  await setReferralRewards(OWNER, { passive: 0 });
  await refer(ACTIVE, REFERRER);
  await identify(ACTIVE, "verified");
  assert.equal(await grantPassiveReferralReward(db, ACTIVE, ADMIN), null);
  await setReferralRewards(OWNER, { passive: 2 });
});

test("active reward is paid at 2 approved hours with its own amount, next to the passive one", async () => {
  assert.equal(await activeGrant(ACTIVE), null);
  await approve(ACTIVE, 1);
  assert.equal(await activeGrant(ACTIVE), null);
  await approve(ACTIVE, 1);
  const reward = await activeGrant(ACTIVE);
  assert.equal(reward.slackId, REFERRER);
  assert.equal(reward.amount, 10);
  assert.equal(await activeGrant(ACTIVE), null);
  assert.equal((await grantPassiveReferralReward(db, ACTIVE, ADMIN)).amount, 2);
  const rows = (await adjustments(REFERRER)).filter((r) => r.ref.includes(ACTIVE));
  assert.deepEqual(rows.map((r) => [r.ref, Number(r.amount)]).sort(), [[ACTIVE, 10], [`referral-passive:${ACTIVE}`, 2]].sort());
});

test("the refer counts split active from passive and total the earnings", async () => {
  const list = await appStore.listReferrals(REFERRER);
  const mine = list.filter((r) => r.name.startsWith("Test "));
  assert.equal(mine.filter((r) => r.active).length, 1);
  assert.equal(mine.filter((r) => !r.active).length, mine.length - 1);
  const account = await appStore.account(REFERRER);
  assert.equal(account.referrals, account.activeReferrals + account.passiveReferrals);
  assert.equal(account.activeReferrals, 1);
  assert.equal(await appStore.referralEarned(REFERRER), 2 + 2 + 10 + 2);
});

test("active reward is not paid when the approving reviewer is the referrer, and its reason names nobody", async () => {
  await refer(REVIEWED_BY_REFERRER, REFERRER);
  await approve(REVIEWED_BY_REFERRER, 2);
  const asReferrer = await adminStore.transaction((client) => grantReferralReward(client, REVIEWED_BY_REFERRER, { slackId: REFERRER, name: "Test Referrer" }));
  assert.equal(asReferrer, null);
  assert.equal((await adjustments(REFERRER)).filter((r) => r.ref === REVIEWED_BY_REFERRER).length, 0);
  const skipped = await db.query("SELECT details FROM admin_log WHERE action = 'referral.reward_skipped' AND actor_slack_id = $1", [REFERRER]);
  assert.equal(skipped.rows[0].details.referred, REVIEWED_BY_REFERRER);
  const reward = await activeGrant(REVIEWED_BY_REFERRER);
  assert.equal(reward.slackId, REFERRER);
  const stored = await db.query("SELECT reason FROM shell_adjustments WHERE slack_id = $1 AND ref = $2", [REFERRER, REVIEWED_BY_REFERRER]);
  assert.equal(stored.rows[0].reason, ACTIVE_REFERRAL_REASON);
  assert.equal(ACTIVE_REFERRAL_REASON, "referral reward: someone you referred got a project approved");
});

test("active reward is never paid for seeded users in production", async () => {
  await refer(SEEDED_IN_PRODUCTION, REFERRER);
  await approve(SEEDED_IN_PRODUCTION, 3);
  process.env.NODE_ENV = "production";
  try {
    assert.equal(await activeGrant(SEEDED_IN_PRODUCTION), null);
  } finally {
    delete process.env.NODE_ENV;
  }
  assert.equal((await adjustments(REFERRER)).filter((r) => r.ref === SEEDED_IN_PRODUCTION).length, 0);
});

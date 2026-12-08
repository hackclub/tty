import { appStore, insertAdjustment } from "./app-store.mjs";
import { isBanned } from "./session.mjs";
import { identityStatus } from "./identity-store.mjs";
import { getReferralRewards } from "./settings.mjs";
import { referralPassiveMessage, sendMakerDm } from "./maker-dm.mjs";
import { NAME_RULE } from "./rsvp-store.mjs";

export const PASSIVE_REF_PREFIX = "referral-passive:";
export const PASSIVE_REASON = "referral reward: someone signed up through your link";
export const SYSTEM_ACTOR = { slackId: "system", name: "system" };

const seededInProduction = (slackId) => process.env.NODE_ENV === "production" && /^UFAKE/.test(slackId ?? "");

export async function grantPassiveReferralReward(db, referredSlackId, actor = SYSTEM_ACTOR) {
  const amount = (await getReferralRewards()).passive;
  if (!(amount > 0)) return null;
  const { rows } = await db.query(
    `SELECT r.referrer_slack_id, CASE WHEN s.name_source = 'slack' AND s.name_rule = $2 THEN s.name END AS name
     FROM referrals r LEFT JOIN rsvps s ON s.slack_id = r.referred_slack_id WHERE r.referred_slack_id = $1`,
    [referredSlackId, NAME_RULE],
  );
  const row = rows[0];
  if (!row || row.referrer_slack_id === referredSlackId) return null;
  if (seededInProduction(referredSlackId) || seededInProduction(row.referrer_slack_id)) return null;
  if (isBanned(referredSlackId) || isBanned(row.referrer_slack_id)) return null;
  const barred = await db.query("SELECT 1 FROM bans WHERE slack_id = ANY($1) AND lifted_at IS NULL", [[referredSlackId, row.referrer_slack_id]]);
  if (barred.rows.length) return null;
  const status = await identityStatus(referredSlackId);
  if (!status.stored || status.verificationStatus !== "verified" || status.yswsEligible === false) return null;
  const granted = await insertAdjustment(db, {
    slackId: row.referrer_slack_id,
    amount,
    reason: PASSIVE_REASON,
    kind: "referral_reward",
    createdBy: actor.slackId,
    ref: `${PASSIVE_REF_PREFIX}${referredSlackId}`,
  });
  if (!granted) return null;
  await db.query(
    "INSERT INTO admin_log (actor_slack_id, actor_name, action, target, user_slack_id, details) VALUES ($1, $2, 'referral.reward_passive', $3, $4, $5)",
    [actor.slackId, actor.name, `user:${row.referrer_slack_id}`, row.referrer_slack_id, JSON.stringify({ referred: referredSlackId, shells: amount })],
  );
  return { slackId: row.referrer_slack_id, amount, name: row.name };
}

export async function notifyPassiveReward(reward, appUrl) {
  await sendMakerDm(reward.slackId, referralPassiveMessage({ name: reward.name, amount: reward.amount, appUrl })).catch((err) => console.warn("referral reward DM failed:", err?.message ?? err));
}

export async function rewardPassiveReferralOnLogin(slackId, appUrl) {
  try {
    const reward = await grantPassiveReferralReward(await appStore.db(), slackId);
    if (reward) await notifyPassiveReward(reward, appUrl);
  } catch (err) {
    console.error("passive referral reward failed:", err?.message ?? err);
  }
}

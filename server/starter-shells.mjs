import { appStore, insertAdjustment } from "./app-store.mjs";
import { hackatimeStore } from "./hackatime-store.mjs";
import { isBannedNow } from "./session.mjs";

export const STARTER_SHELLS = 2;
const REASON = "you connected Hackatime and made a project";
const REF_PREFIX = "starter:";

export async function rewardStarter(slackId) {
  if (process.env.NODE_ENV === "production" && slackId.startsWith("UFAKE")) return false;
  try {
    if (await isBannedNow(slackId)) return false;
    const db = await appStore.db();
    await hackatimeStore.db();
    const { rows } = await db.query("SELECT 1 FROM hackatime_tokens t WHERE t.slack_id = $1 AND EXISTS (SELECT 1 FROM projects p WHERE p.slack_id = t.slack_id)", [slackId]);
    if (!rows.length) return false;
    const granted = await insertAdjustment(db, {
      slackId,
      amount: STARTER_SHELLS,
      reason: REASON,
      kind: "manual",
      createdBy: "system",
      ref: `${REF_PREFIX}${slackId}`,
    });
    return Boolean(granted);
  } catch (err) {
    console.error("starter shells failed:", err?.message ?? err);
    return false;
  }
}

export async function starterPaid(slackId) {
  const { rows } = await (await appStore.db()).query("SELECT 1 FROM shell_adjustments WHERE kind = 'manual' AND ref = $1", [`${REF_PREFIX}${slackId}`]);
  return rows.length > 0;
}

export async function starterPending(slackId) {
  try {
    const { rows } = await (await appStore.db()).query("SELECT 1 FROM projects WHERE slack_id = $1 LIMIT 1", [slackId]);
    return !rows.length && !(await starterPaid(slackId));
  } catch {
    return false;
  }
}

import { rsvpStore } from "./rsvp-store.mjs";
import { appStore, StoreError } from "./app-store.mjs";

const CACHE_MS = 10_000;
export const MAX_REFERRAL_REWARD = 100;

let cached = null;

export async function getReferralReward() {
  if (cached && cached.expires > Date.now()) return cached.value;
  await appStore.db();
  const { rows } = await (await rsvpStore.db()).query("SELECT value FROM app_settings WHERE key = 'referral_reward'");
  const value = rows[0] ? Number(rows[0].value) : 0;
  cached = { value: Number.isFinite(value) && value > 0 ? value : 0, expires: Date.now() + CACHE_MS };
  return cached.value;
}

export async function setReferralReward(amount) {
  const n = typeof amount === "string" && amount.trim() ? Number(amount) : amount;
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0 || n > MAX_REFERRAL_REWARD || Math.round(n * 100) / 100 !== n) {
    throw new StoreError(400, `the referral reward must be 0 to ${MAX_REFERRAL_REWARD} shells with at most 2 decimals`);
  }
  await appStore.db();
  await (await rsvpStore.db()).query(
    `INSERT INTO app_settings (key, value) VALUES ('referral_reward', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [String(n)],
  );
  cached = null;
  return n;
}

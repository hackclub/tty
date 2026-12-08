import { rsvpStore } from "./rsvp-store.mjs";
import { appStore, StoreError } from "./app-store.mjs";
import { requireOwner } from "./owner.mjs";

const CACHE_MS = 10_000;
export const MAX_REFERRAL_REWARD = 100;

let cached = null;

const asAmount = (raw) => {
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : 0;
};

export async function getReferralRewards() {
  if (cached && cached.expires > Date.now()) return cached.value;
  await appStore.db();
  const { rows } = await (await rsvpStore.db()).query("SELECT key, value FROM app_settings WHERE key IN ('referral_reward', 'referral_reward_active', 'referral_reward_passive')");
  const stored = new Map(rows.map((r) => [r.key, r.value]));
  const value = {
    active: asAmount(stored.has("referral_reward_active") ? stored.get("referral_reward_active") : stored.get("referral_reward")),
    passive: asAmount(stored.get("referral_reward_passive")),
  };
  cached = { value, expires: Date.now() + CACHE_MS };
  return value;
}

function validAmount(amount, label) {
  const n = typeof amount === "string" && amount.trim() ? Number(amount) : amount;
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0 || n > MAX_REFERRAL_REWARD || Math.round(n * 100) / 100 !== n) {
    throw new StoreError(400, `the ${label} referral reward must be 0 to ${MAX_REFERRAL_REWARD} shells with at most 2 decimals`);
  }
  return n;
}

export async function setReferralRewards(actor, { active, passive } = {}) {
  requireOwner(actor, "set the referral rewards");
  if (active === undefined && passive === undefined) throw new StoreError(400, "give an active or a passive referral reward");
  const next = {};
  if (active !== undefined) next.active = validAmount(active, "active");
  if (passive !== undefined) next.passive = validAmount(passive, "passive");
  await appStore.db();
  const db = await rsvpStore.db();
  for (const [kind, n] of Object.entries(next)) {
    await db.query(
      `INSERT INTO app_settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [`referral_reward_${kind}`, String(n)],
    );
  }
  cached = null;
  return getReferralRewards();
}

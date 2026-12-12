import { MAX_REFERRAL_REWARD, getReferralRewards, setReferralRewards } from "../../settings.mjs";
import { defined, number } from "../spec.mjs";

const amount = (n) => (Math.round(n * 100) / 100).toFixed(2);

async function current() {
  const rewards = await getReferralRewards();
  const entry = (key, label, value) => ({ key, label, type: "decimal", value: amount(value), min: "0.00", max: amount(MAX_REFERRAL_REWARD), superadmin: true });
  return {
    settings: [
      entry("referral_reward_active", "Referral reward when a referred maker is active (shells)", rewards.active),
      entry("referral_reward_passive", "Referral reward when a referred maker verifies their identity (shells)", rewards.passive),
    ],
  };
}

export default [
  { method: "GET", pattern: "/settings", module: "settings", action: "get", handler: current },
  {
    method: "PATCH",
    pattern: "/settings",
    module: "settings",
    action: "update",
    superadmin: true,
    body: { referral_reward_active: number({ required: false }), referral_reward_passive: number({ required: false }) },
    async handler(ctx) {
      await setReferralRewards(ctx.actor, defined({ active: ctx.body.referral_reward_active, passive: ctx.body.referral_reward_passive }));
      ctx.audit = { target: "settings:referral_rewards", details: { keys: Object.keys(ctx.body) } };
      return current();
    },
  },
];

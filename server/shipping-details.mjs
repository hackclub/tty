import { IDENTITY_KEYS, identityFor, identityStatus } from "./identity-store.mjs";

const SHIPPING_KEYS = IDENTITY_KEYS.filter((key) => key !== "birthday");

function ageInYears(birthday) {
  const born = new Date(`${birthday}T00:00:00Z`);
  if (typeof birthday !== "string" || Number.isNaN(born.getTime())) return null;
  const now = new Date();
  let years = now.getUTCFullYear() - born.getUTCFullYear();
  if (now.getUTCMonth() < born.getUTCMonth() || (now.getUTCMonth() === born.getUTCMonth() && now.getUTCDate() < born.getUTCDate())) years--;
  return years;
}

export async function shippingDetails(slackId) {
  const [identity, status] = await Promise.all([identityFor(slackId), identityStatus(slackId)]);
  if (!identity) return { identity: null, complete: false, missing: status.missing };
  const fields = Object.fromEntries(SHIPPING_KEYS.map((key) => [key, typeof identity[key] === "string" ? identity[key] : ""]));
  return {
    identity: { ...fields, verificationStatus: status.verificationStatus, ageYears: ageInYears(identity.birthday), updatedAt: identity.updatedAt ?? null },
    complete: status.complete,
    missing: status.missing,
  };
}

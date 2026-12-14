import { adminStore } from "../admin-store.mjs";
import { IDENTITY_LIMIT_MESSAGE, identityReadAllowed } from "../identity-limit.mjs";
import { ApiError } from "./fields.mjs";
import { piiFor } from "./shape.mjs";

export async function readPii(ctx, slackId, target, what) {
  if (!ctx.pii) throw new ApiError(403, "forbidden", "Personal data needs a superadmin request that allows it.");
  if (!identityReadAllowed(ctx.actor.slackId)) throw new ApiError(429, "rate_limited", IDENTITY_LIMIT_MESSAGE);
  try {
    await adminStore.log(ctx.actor, "identity.read", target, slackId, { via: "thesis", actor: ctx.actor.emailHash, what });
  } catch (err) {
    console.error("couldn't record the identity read:", err?.name, err?.code);
    throw new ApiError(500, "internal", "Could not record this access in the activity log, so nothing was shown.");
  }
  return piiFor(slackId);
}

export async function readPiiBatch(ctx, slackIds, target, what, orderCount) {
  if (!ctx.pii) throw new ApiError(403, "forbidden", "Personal data needs a superadmin request that allows it.");
  const makers = [...new Set(slackIds)];
  if (!makers.length) return new Map();
  // one budget unit per export so a big grant run fits the hourly limit; every maker still gets an audit row
  if (!identityReadAllowed(ctx.actor.slackId)) throw new ApiError(429, "rate_limited", IDENTITY_LIMIT_MESSAGE);
  try {
    for (const maker of makers) {
      await adminStore.log(ctx.actor, "identity.read", target, maker, { via: "thesis", actor: ctx.actor.emailHash, what, orders: orderCount, makers: makers.length });
    }
  } catch (err) {
    console.error("couldn't record the identity read:", err?.name, err?.code);
    throw new ApiError(500, "internal", "Could not record this access in the activity log, so nothing was shown.");
  }
  return new Map(await Promise.all(makers.map(async (id) => [id, await piiFor(id)])));
}

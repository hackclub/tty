import { createRateLimiter } from "./http.mjs";

export const IDENTITY_READS_PER_HOUR = 60;

const limiter = createRateLimiter({ limit: IDENTITY_READS_PER_HOUR, windowMs: 60 * 60_000 });

export const identityReadAllowed = (slackId) => limiter(`identity:${slackId}`);
export const IDENTITY_LIMIT_MESSAGE = "too many personal data reads this hour, try again later";

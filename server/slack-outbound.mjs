export const slackOutboundAllowed = () =>
  process.env.NODE_ENV === "production" || process.env.SLACK_OUTBOUND === "on" || Boolean((process.env.SLACK_API_URL ?? "").trim());

export const SKIPPED_DEV = "skipped (dev)";

import { z } from "zod";
import { isSlackId } from "../slack-invite.mjs";

export const idSchema = z.string().regex(/^\d{1,18}$/, "a numeric id");
export const slackIdSchema = z.string().max(32).refine((value) => isSlackId(value), "a Slack user ID like U0123ABCD");
export const offsetSchema = z.number().int().min(0).max(1_000_000).optional().describe("how many rows to skip (the page size is 50)");
export const querySchema = z.string().max(100).optional();

export function defineTool(tool) {
  return { write: false, ...tool };
}

export const readTool = (tool) => defineTool({ ...tool, write: false });
export const writeTool = (tool) => defineTool({ ...tool, write: true });

export function text(value, max = 4000) {
  return typeof value === "string" ? value.slice(0, max) : "";
}

export const SECRET_KEY = /token|secret|password|api_?key/i;

export function redactSecrets(value) {
  if (Array.isArray(value)) return value.map(redactSecrets);
  if (value && typeof value === "object" && !(value instanceof Date)) {
    return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, SECRET_KEY.test(key) && inner ? "[redacted]" : redactSecrets(inner)]));
  }
  return value;
}

export const pick = (object, keys) => Object.fromEntries(keys.filter((key) => object && Object.hasOwn(object, key)).map((key) => [key, object[key]]));
export const pickAll = (list, keys) => (Array.isArray(list) ? list.map((item) => pick(item, keys)) : []);

export const ORDER_FIELDS = ["id", "prize", "prizeName", "quantity", "shells", "rate", "valueCents", "status", "statusNote", "dm", "hasFulfilmentNote", "userBanned", "createdAt", "user"];
export const LOG_FIELDS = ["id", "actor", "action", "target", "details", "at", "user"];

export const orderOutput = (order) => pick(order, ORDER_FIELDS);

const PROJECT_FIELDS = ["id", "name", "description", "codeUrl", "demoUrl", "hackatimeProjects", "status", "reviewStage", "queueStage", "approvedHours", "approvedShells", "baselineShells", "shellRate", "trackedHours", "usedAi", "screenshotUrl", "aiUsage", "makerNote", "isUpdate", "updates", "updateNote", "baselineHours", "trackedBaseline", "pinnedSha", "pinnedUrl", "pinnedBranch", "pinnedAt", "repoCheck", "claimedHours", "fastPass", "challengeMultiplier", "challenge", "userBanned", "submittedAt", "reviewedAt", "reviewer", "claim", "createdAt", "updatedAt", "user"];
const logOutput = (entries) => pickAll(redactSecrets(entries), LOG_FIELDS);

export const orderDetailOutput = (detail) => ({
  order: orderOutput(detail.order),
  user: pick(detail.user, ["slackId", "name", "joinedAt", "banned"]),
  balance: pick(detail.balance, ["approved", "adjustments", "spent", "available"]),
  otherOrders: pickAll(detail.otherOrders, ORDER_FIELDS),
  activity: logOutput(detail.activity),
});

export const userDetailOutput = (detail) => ({
  ...pick(detail, ["user", "balance", "adjustments", "bans", "flags", "referralCode", "referredBy", "referrals"]),
  projects: pickAll(detail.projects, PROJECT_FIELDS),
  orders: pickAll(detail.orders, ORDER_FIELDS),
  activity: logOutput(detail.activity),
});

export const shippingOutput = (result) => ({
  order: pick(result.order, ["id", "prize", "prizeName", "quantity", "status"]),
  fulfilment: pick(result.fulfilment, ["identity", "complete", "missing"]),
});

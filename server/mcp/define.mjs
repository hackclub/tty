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

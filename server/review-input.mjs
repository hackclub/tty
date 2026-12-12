import { sanitize } from "../src/lib/chat-shared.mjs";
import { adminStore } from "./admin-store.mjs";
import { hackatimeStartDate } from "./hackatime.mjs";
import { evidenceFlags, evidenceFor } from "./review-evidence.mjs";

export function note(value) {
  if (typeof value !== "string") return "";
  return value.slice(0, 4000).split(/\r?\n/).map(sanitize).join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

export async function evidence(id, refresh, role = null) {
  const project = await adminStore.projectForEvidence(id, { unshipped: role === "admin" });
  const found = await evidenceFor(project, { refresh });
  return { evidence: found, flags: evidenceFlags(project, found, { eventStart: hackatimeStartDate() }) };
}

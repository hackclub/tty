import { StoreError } from "./app-store.mjs";

export const isOwner = (actor) =>
  actor?.thesisSuperadmin === true ||
  (process.env.ADMIN_SLACK_IDS ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean)
    .includes(actor?.slackId);

export function requireOwner(actor, what) {
  if (!isOwner(actor)) throw new StoreError(403, `only owners can ${what}`);
}

import { StoreError } from "./app-store.mjs";

const listedOwner = (slackId) =>
  (process.env.ADMIN_SLACK_IDS ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean)
    .includes(slackId);

export const isOwner = (actor) => actor?.thesisSuperadmin === true || (actor?.via !== "thesis" && listedOwner(actor?.slackId));

export function requireOwner(actor, what) {
  if (!isOwner(actor)) throw new StoreError(403, `only owners can ${what}`);
}

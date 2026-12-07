import { appStore } from "./app-store.mjs";

const REFRESH_MS = 3000;

let banned = new Set();
let loadedAt = 0;
let loading = null;

function load() {
  if (!process.env.DATABASE_URL) return Promise.resolve();
  loading ??= appStore
    .db()
    .then((pool) => pool.query("SELECT slack_id FROM bans WHERE lifted_at IS NULL"))
    .then(({ rows }) => {
      banned = new Set(rows.map((r) => r.slack_id));
      loadedAt = Date.now();
    })
    .catch((err) => {
      if (err?.code !== "42P01") console.warn("bans: couldn't refresh the ban list:", err?.message ?? err);
      loadedAt = Date.now();
    })
    .finally(() => {
      loading = null;
    });
  return loading;
}

export const refreshBans = load;

export function setBannedLocally(slackId, value) {
  const next = new Set(banned);
  if (value) next.add(slackId);
  else next.delete(slackId);
  banned = next;
}

export function isBannedInDb(slackId) {
  if (Date.now() - loadedAt > REFRESH_MS) void load();
  return banned.has(slackId);
}

export async function assertNotBanned(slackId) {
  await load();
  return banned.has(slackId);
}

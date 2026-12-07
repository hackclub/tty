import { appStore } from "./app-store.mjs";

const REFRESH_MS = 3000;
const SCHEMA = `CREATE TABLE IF NOT EXISTS revoked_sessions (
  sid text PRIMARY KEY,
  expires_at timestamptz NOT NULL
)`;

let revoked = new Set();
let loadedAt = 0;
let loading = null;
let schemaReady = null;

async function pool() {
  const db = await appStore.db();
  schemaReady ??= db.query(SCHEMA).catch((err) => {
    schemaReady = null;
    throw err;
  });
  await schemaReady;
  return db;
}

function load() {
  if (!process.env.DATABASE_URL) return Promise.resolve();
  loading ??= pool()
    .then(async (db) => {
      await db.query("DELETE FROM revoked_sessions WHERE expires_at < now()");
      return db.query("SELECT sid FROM revoked_sessions");
    })
    .then(({ rows }) => {
      const next = new Set(rows.map((r) => r.sid));
      for (const sid of revoked) if (pendingLocal.has(sid)) next.add(sid);
      revoked = next;
      loadedAt = Date.now();
    })
    .catch((err) => {
      console.warn("sessions: couldn't refresh the revoked list:", err?.code ?? err?.message ?? err);
      loadedAt = Date.now();
    })
    .finally(() => {
      loading = null;
    });
  return loading;
}

const pendingLocal = new Set();

export const refreshRevokedSessions = load;

export function isSessionRevoked(sid) {
  if (!sid) return false;
  if (Date.now() - loadedAt > REFRESH_MS) void load();
  return revoked.has(sid);
}

export async function revokeSession(sid, expiresAtSeconds) {
  if (!sid) return;
  revoked = new Set(revoked).add(sid);
  pendingLocal.add(sid);
  if (!process.env.DATABASE_URL) return;
  try {
    await (await pool()).query("INSERT INTO revoked_sessions (sid, expires_at) VALUES ($1, to_timestamp($2)) ON CONFLICT (sid) DO NOTHING", [sid, expiresAtSeconds]);
    pendingLocal.delete(sid);
  } catch (err) {
    console.warn("sessions: couldn't store a revoked session:", err?.code ?? err?.message ?? err);
  }
}

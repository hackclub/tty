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
let everLoaded = !process.env.DATABASE_URL;
let lastLoadOk = !process.env.DATABASE_URL;
const pendingLocal = new Map();

async function pool() {
  const db = await appStore.db();
  schemaReady ??= db.query(SCHEMA).catch((err) => {
    schemaReady = null;
    throw err;
  });
  await schemaReady;
  return db;
}

async function persist(db, sid, expiresAtSeconds) {
  await db.query("INSERT INTO revoked_sessions (sid, expires_at) VALUES ($1, to_timestamp($2)) ON CONFLICT (sid) DO NOTHING", [sid, expiresAtSeconds]);
  pendingLocal.delete(sid);
}

function load() {
  if (!process.env.DATABASE_URL) return Promise.resolve();
  loading ??= pool()
    .then(async (db) => {
      for (const [sid, expiresAt] of [...pendingLocal]) await persist(db, sid, expiresAt);
      await db.query("DELETE FROM revoked_sessions WHERE expires_at < now()");
      return db.query("SELECT sid FROM revoked_sessions");
    })
    .then(({ rows }) => {
      const next = new Set(rows.map((r) => r.sid));
      for (const sid of pendingLocal.keys()) next.add(sid);
      revoked = next;
      everLoaded = true;
      lastLoadOk = true;
      loadedAt = Date.now();
    })
    .catch((err) => {
      console.warn("sessions: couldn't refresh the revoked list:", err?.code ?? err?.message ?? err);
      lastLoadOk = false;
      loadedAt = Date.now();
    })
    .finally(() => {
      loading = null;
    });
  return loading;
}

export const refreshRevokedSessions = load;

export const revocationsReady = () => everLoaded && lastLoadOk;

export function isSessionRevoked(sid) {
  if (!sid) return false;
  if (Date.now() - loadedAt > REFRESH_MS) void load();
  return revoked.has(sid);
}

export async function revokeSession(sid, expiresAtSeconds) {
  if (!sid) return true;
  revoked = new Set(revoked).add(sid);
  if (!process.env.DATABASE_URL) return true;
  pendingLocal.set(sid, expiresAtSeconds);
  try {
    await persist(await pool(), sid, expiresAtSeconds);
    return true;
  } catch (err) {
    console.warn("sessions: couldn't store a revoked session:", err?.code ?? err?.message ?? err);
    return false;
  }
}

import { appStore } from "../app-store.mjs";
import { NONCE_SECONDS } from "./signing.mjs";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS thesis_nonces (
  key_id text NOT NULL,
  nonce text NOT NULL,
  seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (key_id, nonce)
);
CREATE INDEX IF NOT EXISTS thesis_nonces_seen ON thesis_nonces (seen_at);
CREATE TABLE IF NOT EXISTS thesis_idempotency (
  key_id text NOT NULL,
  idem_key text NOT NULL,
  method text NOT NULL,
  path text NOT NULL,
  body_sha text NOT NULL,
  status integer,
  response jsonb,
  state text NOT NULL DEFAULT 'running' CHECK (state IN ('running', 'done')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (key_id, idem_key)
);
ALTER TABLE thesis_idempotency ADD COLUMN IF NOT EXISTS caller text NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS thesis_idempotency_created ON thesis_idempotency (created_at);
`;

export const IDEMPOTENCY_HOURS = 24;
export const RUNNING_STALE_MINUTES = 5;
const PRUNE_EVERY_MS = 30_000;

let ready = null;
let prunedAt = 0;

export async function thesisAdminDb() {
  const pool = await appStore.db();
  ready ??= pool.query(SCHEMA).catch((err) => {
    ready = null;
    throw err;
  });
  await ready;
  return pool;
}

export async function pruneThesisAdminTables() {
  const pool = await thesisAdminDb();
  await pool.query(`DELETE FROM thesis_nonces WHERE seen_at < now() - make_interval(secs => ${NONCE_SECONDS})`);
  await pool.query(`DELETE FROM thesis_idempotency WHERE created_at < now() - interval '${IDEMPOTENCY_HOURS} hours'`);
}

function pruneSoon() {
  if (Date.now() - prunedAt < PRUNE_EVERY_MS) return;
  prunedAt = Date.now();
  pruneThesisAdminTables().catch(() => {});
}

export async function recordNonce(keyId, nonce) {
  const pool = await thesisAdminDb();
  pruneSoon();
  await pool.query(`DELETE FROM thesis_nonces WHERE key_id = $1 AND nonce = $2 AND seen_at < now() - make_interval(secs => ${NONCE_SECONDS})`, [keyId, nonce]);
  const { rowCount } = await pool.query("INSERT INTO thesis_nonces (key_id, nonce) VALUES ($1, $2) ON CONFLICT DO NOTHING", [keyId, nonce]);
  return rowCount === 1;
}

export async function beginIdempotent({ keyId, key, method, path, bodySha, caller }) {
  const pool = await thesisAdminDb();
  await pool.query(
    `DELETE FROM thesis_idempotency WHERE key_id = $1 AND idem_key = $2
       AND (created_at < now() - interval '${IDEMPOTENCY_HOURS} hours' OR (state = 'running' AND created_at < now() - interval '${RUNNING_STALE_MINUTES} minutes'))`,
    [keyId, key],
  );
  const inserted = await pool.query(
    "INSERT INTO thesis_idempotency (key_id, idem_key, method, path, body_sha, caller) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING",
    [keyId, key, method, path, bodySha, caller],
  );
  if (inserted.rowCount === 1) return { state: "new" };
  const { rows } = await pool.query("SELECT method, path, body_sha, caller, status, response, state FROM thesis_idempotency WHERE key_id = $1 AND idem_key = $2", [keyId, key]);
  const row = rows[0];
  if (!row) return beginIdempotent({ keyId, key, method, path, bodySha, caller });
  if (row.method !== method || row.path !== path || row.body_sha !== bodySha || row.caller !== caller) return { state: "conflict" };
  if (row.state === "running") return { state: "running" };
  return { state: "replay", status: row.status, response: row.response };
}

export async function finishIdempotent(keyId, key, status, response) {
  const pool = await thesisAdminDb();
  await pool.query("UPDATE thesis_idempotency SET state = 'done', status = $3, response = $4 WHERE key_id = $1 AND idem_key = $2", [keyId, key, status, JSON.stringify(response)]);
}

export async function dropIdempotent(keyId, key) {
  const pool = await thesisAdminDb();
  await pool.query("DELETE FROM thesis_idempotency WHERE key_id = $1 AND idem_key = $2 AND state = 'running'", [keyId, key]);
}

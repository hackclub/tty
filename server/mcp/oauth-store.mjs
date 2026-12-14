import { randomBytes } from "node:crypto";
import { adminStore } from "../admin-store.mjs";
import { sha256 } from "./tokens.mjs";

export const REQUEST_TTL_MS = 10 * 60_000;
export const CODE_TTL_MS = 5 * 60_000;
const USED_CODE_TTL = "1 hour";
const CLEANUP_BATCH = 200;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS mcp_oauth_state (
  kind text NOT NULL CHECK (kind IN ('request', 'code')),
  id text PRIMARY KEY,
  payload jsonb NOT NULL,
  family text,
  expires_at timestamptz NOT NULL,
  used_at timestamptz
);
CREATE INDEX IF NOT EXISTS mcp_oauth_state_expires ON mcp_oauth_state (expires_at);
`;

let ready = null;
async function db() {
  ready ??= (async () => {
    const pool = await adminStore.db();
    await pool.query(SCHEMA);
    return pool;
  })().catch((err) => {
    ready = null;
    throw err;
  });
  return ready;
}

async function insert(kind, id, payload, ttlMs) {
  const pool = await db();
  await pool.query(
    `DELETE FROM mcp_oauth_state WHERE id IN (
       SELECT id FROM mcp_oauth_state WHERE expires_at < now() - interval '${USED_CODE_TTL}' LIMIT ${CLEANUP_BATCH})`,
  );
  await pool.query("INSERT INTO mcp_oauth_state (kind, id, payload, expires_at) VALUES ($1, $2, $3, $4)", [kind, id, JSON.stringify(payload), new Date(Date.now() + ttlMs)]);
}

export async function saveRequest(payload) {
  const id = randomBytes(24).toString("base64url");
  await insert("request", id, payload, REQUEST_TTL_MS);
  return id;
}

export async function peekRequest(id) {
  if (!id) return null;
  const pool = await db();
  const { rows } = await pool.query("SELECT payload FROM mcp_oauth_state WHERE id = $1 AND kind = 'request' AND expires_at > now()", [id]);
  return rows[0]?.payload ?? null;
}

export async function takeRequest(id) {
  if (!id) return null;
  const pool = await db();
  const { rows } = await pool.query("DELETE FROM mcp_oauth_state WHERE id = $1 AND kind = 'request' AND expires_at > now() RETURNING payload", [id]);
  return rows[0]?.payload ?? null;
}

export async function saveCode(payload) {
  const code = randomBytes(32).toString("base64url");
  await insert("code", sha256(code), payload, CODE_TTL_MS);
  return code;
}

export async function consumeCode(code, family) {
  const pool = await db();
  const id = sha256(code);
  const { rows } = await pool.query(
    "UPDATE mcp_oauth_state SET used_at = now(), family = $2 WHERE id = $1 AND kind = 'code' AND used_at IS NULL AND expires_at > now() RETURNING payload",
    [id, family],
  );
  if (rows[0]) return { status: "fresh", payload: rows[0].payload };
  const used = await pool.query(
    `SELECT payload, family FROM mcp_oauth_state WHERE id = $1 AND kind = 'code' AND used_at IS NOT NULL AND used_at > now() - interval '${USED_CODE_TTL}'`,
    [id],
  );
  if (used.rows[0]) return { status: "used", clientId: used.rows[0].payload.client?.clientId ?? null, family: used.rows[0].family };
  return { status: "missing" };
}

export async function flagCodeReuse(code) {
  const pool = await db();
  await pool.query("UPDATE mcp_oauth_state SET payload = payload || '{\"reused\":true}'::jsonb WHERE id = $1 AND kind = 'code'", [sha256(code)]);
}

export async function codeWasReused(code) {
  const pool = await db();
  const { rows } = await pool.query("SELECT payload->>'reused' AS reused FROM mcp_oauth_state WHERE id = $1 AND kind = 'code'", [sha256(code)]);
  return rows[0]?.reused === "true";
}

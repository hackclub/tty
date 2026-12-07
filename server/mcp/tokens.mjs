import { createHash, randomBytes } from "node:crypto";
import { StoreError } from "../app-store.mjs";
import { adminStore } from "../admin-store.mjs";
import { ACCESS_TTL_S, PERSONAL_DEFAULT_DAYS, PERSONAL_MAX_DAYS, PERSONAL_MAX_PER_USER, REFRESH_FAMILY_DAYS, REFRESH_TTL_DAYS, SCOPES, SENSITIVE_MAX_DAYS } from "./config.mjs";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS mcp_clients (
  client_id text PRIMARY KEY,
  name text NOT NULL,
  redirect_uris text[] NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS mcp_tokens (
  id bigserial PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('oauth', 'personal')),
  token_hash text NOT NULL UNIQUE,
  display text NOT NULL,
  name text NOT NULL,
  slack_id text NOT NULL,
  client_id text,
  family text,
  scopes text[] NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  last_used_at timestamptz
);
CREATE INDEX IF NOT EXISTS mcp_tokens_slack ON mcp_tokens (slack_id, created_at DESC);
CREATE INDEX IF NOT EXISTS mcp_tokens_family ON mcp_tokens (family) WHERE family IS NOT NULL;
CREATE TABLE IF NOT EXISTS mcp_refresh_tokens (
  token_hash text PRIMARY KEY,
  family text NOT NULL,
  slack_id text NOT NULL,
  client_id text NOT NULL,
  scopes text[] NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  revoked_at timestamptz
);
CREATE INDEX IF NOT EXISTS mcp_refresh_family ON mcp_refresh_tokens (family);
UPDATE mcp_tokens SET display = left(display, 8) || '...' || right(display, 4) WHERE length(display) > 15;
UPDATE admin_log SET details = jsonb_set(details, '{args}', ((details->'args') - 'note') || jsonb_build_object('noteLength', coalesce(length(details->'args'->>'note'), 0)))
  WHERE action = 'mcp.set_order_fulfilment_note' AND jsonb_typeof(details->'args') = 'object' AND (details->'args') ? 'note';
`;

const TOUCH_MS = 5 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
const MAX_CLIENTS = 2000;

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

export const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const random = (prefix) => `${prefix}${randomBytes(32).toString("base64url")}`;
const display = (token) => `${token.slice(0, 8)}...${token.slice(-4)}`;
const iso = (value) => (value ? value.toISOString() : null);

const toToken = (r) => ({
  id: String(r.id),
  kind: r.kind,
  name: r.name,
  display: r.display,
  slackId: r.slack_id,
  userName: r.user_name ?? null,
  clientId: r.client_id,
  scopes: r.scopes,
  createdAt: iso(r.created_at),
  expiresAt: iso(r.expires_at),
  revokedAt: iso(r.revoked_at),
  lastUsedAt: iso(r.last_used_at),
  active: !r.revoked_at && r.expires_at > new Date(),
});

export function cleanScopes(value) {
  const list = Array.isArray(value) ? value : [];
  const scopes = [...new Set(list.filter((scope) => SCOPES.includes(scope)))];
  if (!scopes.length) throw new StoreError(400, "pick at least one scope");
  if ((scopes.includes("tty:write") || scopes.includes("tty:sensitive")) && !scopes.includes("tty:read")) scopes.unshift("tty:read");
  return scopes;
}

export async function registerClient({ name, redirectUris }) {
  const pool = await db();
  const { rows } = await pool.query("SELECT count(*)::int AS n FROM mcp_clients");
  if (rows[0].n >= MAX_CLIENTS) {
    await pool.query(
      "DELETE FROM mcp_clients c WHERE c.created_at < now() - interval '1 day' AND NOT EXISTS (SELECT 1 FROM mcp_tokens t WHERE t.client_id = c.client_id) AND NOT EXISTS (SELECT 1 FROM mcp_refresh_tokens r WHERE r.client_id = c.client_id)",
    );
    const again = await pool.query("SELECT count(*)::int AS n FROM mcp_clients");
    if (again.rows[0].n >= MAX_CLIENTS) throw new StoreError(503, "too many registered clients");
  }
  const clientId = `tty_client_${randomBytes(16).toString("base64url")}`;
  await pool.query("INSERT INTO mcp_clients (client_id, name, redirect_uris) VALUES ($1, $2, $3)", [clientId, name, redirectUris]);
  return { clientId, name, redirectUris };
}

export async function findClient(clientId) {
  if (typeof clientId !== "string" || clientId.length > 80) return null;
  const { rows } = await (await db()).query("SELECT * FROM mcp_clients WHERE client_id = $1", [clientId]);
  return rows[0] ? { clientId: rows[0].client_id, name: rows[0].name, redirectUris: rows[0].redirect_uris, createdAt: iso(rows[0].created_at) } : null;
}

async function insertAccess(pool, { kind, name, slackId, clientId = null, family = null, scopes, ttlMs }) {
  const token = random(kind === "personal" ? "tty_pat_" : "tty_mcp_");
  const { rows } = await pool.query(
    `INSERT INTO mcp_tokens (kind, token_hash, display, name, slack_id, client_id, family, scopes, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now() + ($9::double precision * interval '1 millisecond')) RETURNING *`,
    [kind, sha256(token), display(token), name, slackId, clientId, family, scopes, ttlMs],
  );
  return { token, record: toToken(rows[0]) };
}

export async function issueOauthTokens({ slackId, client, scopes: requested, family = randomBytes(12).toString("hex"), familyStartedAt = null }) {
  const pool = await db();
  const sensitiveExpired = familyStartedAt && Date.now() - familyStartedAt.getTime() > SENSITIVE_MAX_DAYS * DAY_MS;
  const scopes = sensitiveExpired ? requested.filter((scope) => scope !== "tty:sensitive") : requested;
  const access = await insertAccess(pool, { kind: "oauth", name: `OAuth: ${client.name}`.slice(0, 60), slackId, clientId: client.clientId, family, scopes, ttlMs: ACCESS_TTL_S * 1000 });
  const refresh = random("tty_rt_");
  const started = familyStartedAt ?? new Date();
  const expires = Math.min(Date.now() + REFRESH_TTL_DAYS * DAY_MS, started.getTime() + REFRESH_FAMILY_DAYS * DAY_MS);
  await pool.query(
    "INSERT INTO mcp_refresh_tokens (token_hash, family, slack_id, client_id, scopes, expires_at) VALUES ($1, $2, $3, $4, $5, $6)",
    [sha256(refresh), family, slackId, client.clientId, scopes, new Date(expires)],
  );
  return { accessToken: access.token, refreshToken: refresh, expiresIn: ACCESS_TTL_S, scopes };
}

export async function rotateRefresh(refreshToken, clientId) {
  const pool = await db();
  const hash = sha256(refreshToken);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const found = (await client.query("SELECT * FROM mcp_refresh_tokens WHERE token_hash = $1 FOR UPDATE", [hash])).rows[0];
    if (!found || found.client_id !== clientId) {
      await client.query("ROLLBACK");
      return null;
    }
    if (found.used_at || found.revoked_at) {
      await revokeFamilyWith(client, found.family);
      await client.query("COMMIT");
      return null;
    }
    if (found.expires_at <= new Date()) {
      await client.query("ROLLBACK");
      return null;
    }
    await client.query("UPDATE mcp_refresh_tokens SET used_at = now() WHERE token_hash = $1", [hash]);
    const first = (await client.query("SELECT min(created_at) AS at FROM mcp_refresh_tokens WHERE family = $1", [found.family])).rows[0];
    await client.query("COMMIT");
    return { slackId: found.slack_id, scopes: found.scopes, family: found.family, familyStartedAt: first.at };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function revokeFamily(family) {
  await revokeFamilyWith(await db(), family);
}

async function revokeFamilyWith(runner, family) {
  await runner.query("UPDATE mcp_tokens SET revoked_at = coalesce(revoked_at, now()) WHERE family = $1", [family]);
  await runner.query("UPDATE mcp_refresh_tokens SET revoked_at = coalesce(revoked_at, now()) WHERE family = $1", [family]);
}

export async function revokeByValue(value, clientId) {
  const pool = await db();
  const hash = sha256(value);
  const access = (await pool.query("SELECT family, client_id, kind FROM mcp_tokens WHERE token_hash = $1", [hash])).rows[0];
  const refresh = (await pool.query("SELECT family, client_id FROM mcp_refresh_tokens WHERE token_hash = $1", [hash])).rows[0];
  const hit = refresh ?? (access?.kind === "oauth" ? access : null);
  if (!hit || hit.client_id !== clientId) return;
  await revokeFamilyWith(pool, hit.family);
}

export async function lookupAccess(token) {
  const pool = await db();
  const { rows } = await pool.query(
    `SELECT t.*, s.name AS user_name FROM mcp_tokens t LEFT JOIN rsvps s ON s.slack_id = t.slack_id WHERE t.token_hash = $1`,
    [sha256(token)],
  );
  const row = rows[0];
  if (!row) return { error: "invalid" };
  if (row.revoked_at) return { error: "revoked" };
  if (row.expires_at <= new Date()) return { error: "expired" };
  if (!row.last_used_at || Date.now() - row.last_used_at.getTime() > TOUCH_MS) {
    pool.query("UPDATE mcp_tokens SET last_used_at = now() WHERE id = $1", [row.id]).catch(() => {});
  }
  return { token: toToken(row) };
}

export async function createPersonalToken(slackId, { name, scopes, days }) {
  const label = typeof name === "string" ? name.trim().slice(0, 60) : "";
  if (!label) throw new StoreError(400, "give the token a name");
  const granted = cleanScopes(scopes);
  const sensitive = granted.includes("tty:sensitive");
  const maxDays = sensitive ? SENSITIVE_MAX_DAYS : PERSONAL_MAX_DAYS;
  const lifetime = days === undefined || days === null ? Math.min(PERSONAL_DEFAULT_DAYS, maxDays) : Number(days);
  if (!Number.isInteger(lifetime) || lifetime < 1 || lifetime > maxDays) throw new StoreError(400, `expiry must be 1 to ${maxDays} days${sensitive ? " for a token with sensitive access" : ""}`);
  const pool = await db();
  const { rows } = await pool.query("SELECT count(*)::int AS n FROM mcp_tokens WHERE slack_id = $1 AND kind = 'personal' AND revoked_at IS NULL AND expires_at > now()", [slackId]);
  if (rows[0].n >= PERSONAL_MAX_PER_USER) throw new StoreError(409, `you already have ${PERSONAL_MAX_PER_USER} active tokens, revoke one first`);
  return insertAccess(pool, { kind: "personal", name: label, slackId, scopes: granted, ttlMs: lifetime * DAY_MS });
}

export async function listTokens({ slackId = null, all = false } = {}) {
  const pool = await db();
  const { rows } = await pool.query(
    `SELECT t.*, s.name AS user_name FROM mcp_tokens t LEFT JOIN rsvps s ON s.slack_id = t.slack_id
     WHERE ($1::boolean OR t.slack_id = $2) AND t.created_at > now() - interval '90 days' AND NOT (t.kind = 'oauth' AND (t.revoked_at IS NOT NULL OR t.expires_at < now()))
     ORDER BY t.created_at DESC LIMIT 200`,
    [all, slackId],
  );
  return rows.map(toToken);
}

export async function revokeToken(id, { slackId = null, any = false } = {}) {
  if (!/^\d{1,18}$/.test(String(id))) throw new StoreError(400, "invalid token id");
  const pool = await db();
  const { rows } = await pool.query("SELECT id, family, slack_id, name FROM mcp_tokens WHERE id = $1", [id]);
  const row = rows[0];
  if (!row || (!any && row.slack_id !== slackId)) throw new StoreError(404, "token not found");
  if (row.family) await revokeFamilyWith(pool, row.family);
  else await pool.query("UPDATE mcp_tokens SET revoked_at = coalesce(revoked_at, now()) WHERE id = $1", [id]);
  return { id: String(row.id), name: row.name, slackId: row.slack_id };
}

export async function pruneExpired() {
  const pool = await db();
  await pool.query("DELETE FROM mcp_tokens WHERE expires_at < now() - interval '30 days'");
  await pool.query("DELETE FROM mcp_refresh_tokens WHERE expires_at < now() - interval '30 days'");
}

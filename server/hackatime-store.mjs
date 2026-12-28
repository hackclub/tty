import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { hackatimeTokenKeys } from "./keys.mjs";
import { rsvpStore } from "./rsvp-store.mjs";

const SCHEMA = `CREATE TABLE IF NOT EXISTS hackatime_tokens (
  slack_id text PRIMARY KEY,
  hackatime_user_id bigint,
  access_token text NOT NULL,
  refresh_token text,
  expires_at timestamptz,
  scope text NOT NULL DEFAULT '',
  connected_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
)`;

const encode = (parts) => parts.map((part) => (typeof part === "string" ? part : part.toString("base64url"))).join(".");

const aad = (slackId) => Buffer.from(`tty hackatime token:${slackId}`);

function seal(value, slackId) {
  if (!value) return null;
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", hackatimeTokenKeys().current, iv);
  cipher.setAAD(aad(slackId));
  const data = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return encode(["v3", iv, data, cipher.getAuthTag()]);
}

function open(key, iv, data, tag, associated) {
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
    if (associated) decipher.setAAD(associated);
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(data, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

function unseal(sealed, slackId) {
  const [version, iv, data, tag] = (sealed ?? "").split(".");
  if (!["v1", "v2", "v3"].includes(version) || !iv || !data || !tag) return null;
  const keys = hackatimeTokenKeys();
  const candidates = (version === "v1" ? [keys.legacy] : version === "v2" ? [keys.current, keys.derived] : [keys.current]).filter(Boolean);
  const associated = version === "v3" ? aad(slackId) : null;
  for (const key of candidates) {
    const value = open(key, iv, data, tag, associated);
    if (value !== null) return { value, current: version === "v3" && key === keys.current };
  }
  return null;
}

class HackatimeStore {
  ready = null;

  async db() {
    const pool = await rsvpStore.db();
    this.ready ??= pool
      .query(SCHEMA)
      .then(() => {})
      .catch((err) => {
        this.ready = null;
        throw err;
      });
    await this.ready;
    return pool;
  }

  async get(slackId) {
    const { rows } = await (await this.db()).query("SELECT * FROM hackatime_tokens WHERE slack_id = $1", [slackId]);
    const row = rows[0];
    const access = row && unseal(row.access_token, slackId);
    if (!access) return null;
    const refresh = row.refresh_token ? unseal(row.refresh_token, slackId) : null;
    const accessToken = access.value;
    const refreshToken = refresh?.value ?? null;
    if (!access.current || (refresh && !refresh.current)) await this.reseal(slackId, accessToken, refreshToken);
    return { accessToken, refreshToken, expiresAt: row.expires_at, hackatimeUserId: row.hackatime_user_id };
  }

  async reseal(slackId, accessToken, refreshToken) {
    await (await this.db()).query("UPDATE hackatime_tokens SET access_token = $2, refresh_token = $3 WHERE slack_id = $1", [slackId, seal(accessToken, slackId), seal(refreshToken, slackId)]).catch((err) => {
      console.warn(`hackatime: couldn't re-encrypt a stored token (${err?.code ?? err?.name ?? "error"})`);
    });
  }

  async slackIdForHackatimeId(hackatimeId) {
    const { rows } = await (await this.db()).query("SELECT slack_id FROM hackatime_tokens WHERE hackatime_user_id = $1", [hackatimeId]);
    return rows.length === 1 ? rows[0].slack_id : null;
  }

  async connected(slackId) {
    return Boolean(await this.get(slackId));
  }

  async claim(slackId, token) {
    if (token.hackatimeUserId === null) {
      await this.save(slackId, token);
      return true;
    }
    const client = await (await this.db()).connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`hackatime account:${token.hackatimeUserId}`]);
      const { rowCount } = await client.query("SELECT 1 FROM hackatime_tokens WHERE hackatime_user_id = $1 AND slack_id <> $2 LIMIT 1", [token.hackatimeUserId, slackId]);
      if (rowCount === 0) await this.save(slackId, token, client);
      await client.query("COMMIT");
      return rowCount === 0;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  async save(slackId, { accessToken, refreshToken, expiresAt, scope, hackatimeUserId }, client = null) {
    await (client ?? (await this.db())).query(
      `INSERT INTO hackatime_tokens (slack_id, hackatime_user_id, access_token, refresh_token, expires_at, scope)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (slack_id) DO UPDATE SET hackatime_user_id = EXCLUDED.hackatime_user_id, access_token = EXCLUDED.access_token,
         refresh_token = EXCLUDED.refresh_token, expires_at = EXCLUDED.expires_at, scope = EXCLUDED.scope, updated_at = now()`,
      [slackId, hackatimeUserId, seal(accessToken, slackId), seal(refreshToken, slackId), expiresAt, scope],
    );
  }

  async remove(slackId) {
    await (await this.db()).query("DELETE FROM hackatime_tokens WHERE slack_id = $1", [slackId]);
  }
}

const g = globalThis;
export const hackatimeStore = (g.__ttyHackatimeTokens ??= new HackatimeStore());

import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { sessionSecret } from "../src/lib/session-token.mjs";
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

const tokenKey = () => Buffer.from(hkdfSync("sha256", sessionSecret(), "", "tty hackatime tokens", 32));

function seal(value) {
  if (!value) return null;
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", tokenKey(), iv);
  const data = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return ["v1", iv, data, cipher.getAuthTag()].map((part) => (typeof part === "string" ? part : part.toString("base64url"))).join(".");
}

function unseal(sealed) {
  const [version, iv, data, tag] = (sealed ?? "").split(".");
  if (version !== "v1" || !iv || !data || !tag) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", tokenKey(), Buffer.from(iv, "base64url"));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(data, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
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
    const accessToken = row && unseal(row.access_token);
    if (!accessToken) return null;
    return { accessToken, refreshToken: row.refresh_token ? unseal(row.refresh_token) : null, expiresAt: row.expires_at, hackatimeUserId: row.hackatime_user_id };
  }

  async connected(slackId) {
    return Boolean(await this.get(slackId));
  }

  async save(slackId, { accessToken, refreshToken, expiresAt, scope, hackatimeUserId }) {
    await (await this.db()).query(
      `INSERT INTO hackatime_tokens (slack_id, hackatime_user_id, access_token, refresh_token, expires_at, scope)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (slack_id) DO UPDATE SET hackatime_user_id = EXCLUDED.hackatime_user_id, access_token = EXCLUDED.access_token,
         refresh_token = EXCLUDED.refresh_token, expires_at = EXCLUDED.expires_at, scope = EXCLUDED.scope, updated_at = now()`,
      [slackId, hackatimeUserId, seal(accessToken), seal(refreshToken), expiresAt, scope],
    );
  }

  async remove(slackId) {
    await (await this.db()).query("DELETE FROM hackatime_tokens WHERE slack_id = $1", [slackId]);
  }
}

const g = globalThis;
export const hackatimeStore = (g.__ttyHackatimeTokens ??= new HackatimeStore());

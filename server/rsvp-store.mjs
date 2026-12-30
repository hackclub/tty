import { Pool } from "pg";

export const PLACEHOLDER_NAME = "Hack Clubber";
export const NAME_RULE = "display";

const toRsvp = (r) => ({ slackId: r.slack_id, name: r.name, nameSource: r.name_source ?? null, nameRule: r.name_rule ?? null, sub: r.sub, at: r.at.toISOString() });

export const isCurrentSlackName = (rsvp) => Boolean(rsvp?.name) && rsvp.nameSource === "slack" && rsvp.nameRule === NAME_RULE;

export async function resetOldNames(db) {
  await db.query("ALTER TABLE rsvps ADD COLUMN IF NOT EXISTS name_rule text");
  const { rowCount } = await db.query(
    `UPDATE rsvps SET name = $1, name_source = 'placeholder', name_rule = $2, name_checked_at = NULL, name_attempted_at = NULL
     WHERE name_rule IS NULL AND slack_id NOT LIKE 'UFAKE%'`,
    [PLACEHOLDER_NAME, NAME_RULE],
  );
  return rowCount;
}

class RsvpStore {
  pool = null;
  ready = null;

  db() {
    if (!this.pool) {
      const connectionString = process.env.DATABASE_URL;
      if (!connectionString) throw new Error("DATABASE_URL is not set");
      this.pool = new Pool({ connectionString, max: 5 });
      this.pool.on("error", (err) => console.error("postgres idle client error:", err?.message ?? err));
    }
    this.ready ??= this.pool
      .query(
        `CREATE TABLE IF NOT EXISTS rsvps (
          slack_id text PRIMARY KEY,
          name text NOT NULL,
          sub text NOT NULL,
          at timestamptz NOT NULL DEFAULT now()
        )`,
      )
      .then(() =>
        this.pool.query(
          `ALTER TABLE rsvps ADD COLUMN IF NOT EXISTS name_source text;
           ALTER TABLE rsvps ADD COLUMN IF NOT EXISTS name_checked_at timestamptz;
           ALTER TABLE rsvps ADD COLUMN IF NOT EXISTS name_attempted_at timestamptz;
           ALTER TABLE rsvps ADD COLUMN IF NOT EXISTS signup_utm_source text;
           ALTER TABLE rsvps ADD COLUMN IF NOT EXISTS signup_utm_medium text;
           ALTER TABLE rsvps ADD COLUMN IF NOT EXISTS signup_utm_campaign text;
           ALTER TABLE rsvps ADD COLUMN IF NOT EXISTS signup_referrer text;
           ALTER TABLE rsvps ADD COLUMN IF NOT EXISTS signup_with_ref boolean;
           ALTER TABLE rsvps ADD COLUMN IF NOT EXISTS mailing_synced_at timestamptz`,
        ),
      )
      .then(() => resetOldNames(this.pool))
      .then((reset) => {
        if (reset) console.log(`rsvps: reset ${reset} names stored under the old name rules to the placeholder`);
      })
      .catch((err) => {
        this.ready = null;
        throw err;
      });
    return this.ready.then(() => this.pool);
  }

  async get(slackId) {
    const { rows } = await (await this.db()).query("SELECT * FROM rsvps WHERE slack_id = $1", [slackId]);
    return rows[0] ? toRsvp(rows[0]) : null;
  }

  async add(rsvp) {
    const db = await this.db();
    const source = rsvp.source ?? null;
    const inserted = await db.query(
      `INSERT INTO rsvps (slack_id, name, sub, name_source, name_rule, name_checked_at, signup_utm_source, signup_utm_medium, signup_utm_campaign, signup_referrer, signup_with_ref)
       VALUES ($1, $2, $3, $4, $5, CASE WHEN $4 = 'slack' THEN now() END, $6, $7, $8, $9, $10) ON CONFLICT (slack_id) DO NOTHING RETURNING *`,
      [rsvp.slackId, rsvp.name, rsvp.sub, rsvp.nameSource ?? null, NAME_RULE, source?.utmSource ?? null, source?.utmMedium ?? null, source?.utmCampaign ?? null, source?.referrer ?? null, source ? source.withReferral === true : null],
    );
    if (inserted.rows[0]) return { rsvp: toRsvp(inserted.rows[0]), created: true };
    return { rsvp: await this.get(rsvp.slackId), created: false };
  }

  async setSlackName(slackId, name, source = "slack") {
    await (await this.db()).query(
      "UPDATE rsvps SET name = $2, name_source = $3, name_rule = $4, name_checked_at = now(), name_attempted_at = now() WHERE slack_id = $1",
      [slackId, name, source, NAME_RULE],
    );
  }

  async currentNames() {
    const { rows } = await (await this.db()).query("SELECT slack_id, CASE WHEN name_source = 'slack' THEN name ELSE $1 END AS name FROM rsvps WHERE name_rule = $2", [PLACEHOLDER_NAME, NAME_RULE]);
    return rows.map((r) => ({ slackId: r.slack_id, name: r.name }));
  }

  async claimStaleName() {
    const { rows } = await (await this.db()).query(
      `UPDATE rsvps SET name_attempted_at = now() WHERE slack_id = (
         SELECT slack_id FROM rsvps
         WHERE slack_id NOT LIKE 'UFAKE%'
           AND (name_source IS DISTINCT FROM 'slack' OR name_checked_at IS NULL OR name_checked_at < now() - interval '7 days')
           AND (name_attempted_at IS NULL OR name_attempted_at < now() - interval '1 hour')
         ORDER BY name_attempted_at NULLS FIRST, at
         LIMIT 1 FOR UPDATE SKIP LOCKED
       ) RETURNING slack_id`,
    );
    return rows[0]?.slack_id ?? null;
  }

  async count() {
    const { rows } = await (await this.db()).query("SELECT count(*)::int AS n FROM rsvps");
    return rows[0].n;
  }
}

const g = globalThis;
export const rsvpStore = (g.__ttyRsvpsPg ??= new RsvpStore());

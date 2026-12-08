import { Pool } from "pg";

const toRsvp = (r) => ({ slackId: r.slack_id, name: r.name, sub: r.sub, at: r.at.toISOString() });

class RsvpStore {
  pool = null;
  ready = null;

  db() {
    if (!this.pool) {
      const connectionString = process.env.DATABASE_URL;
      if (!connectionString) throw new Error("DATABASE_URL is not set");
      this.pool = new Pool({ connectionString, max: 5 });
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
           ALTER TABLE rsvps ADD COLUMN IF NOT EXISTS name_attempted_at timestamptz`,
        ),
      )
      .then(() => {})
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
    const inserted = await db.query(
      "INSERT INTO rsvps (slack_id, name, sub, name_source, name_checked_at) VALUES ($1, $2, $3, $4, CASE WHEN $4 = 'slack' THEN now() END) ON CONFLICT (slack_id) DO NOTHING RETURNING *",
      [rsvp.slackId, rsvp.name, rsvp.sub, rsvp.nameSource ?? null],
    );
    if (inserted.rows[0]) return { rsvp: toRsvp(inserted.rows[0]), created: true };
    return { rsvp: await this.get(rsvp.slackId), created: false };
  }

  async setSlackName(slackId, name) {
    await (await this.db()).query("UPDATE rsvps SET name = $2, name_source = 'slack', name_checked_at = now(), name_attempted_at = now() WHERE slack_id = $1", [slackId, name]);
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

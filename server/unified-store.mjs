import { appStore } from "./app-store.mjs";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS unified_pushes (
  project_id bigint PRIMARY KEY,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'sent', 'dry_run', 'failed', 'cancelled')),
  attempts integer NOT NULL DEFAULT 0,
  last_error text NOT NULL DEFAULT '',
  airtable_record_id text,
  payload jsonb NOT NULL DEFAULT '{}',
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  claimed_at timestamptz,
  sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS unified_pushes_due ON unified_pushes (status, next_attempt_at);
ALTER TABLE unified_pushes ADD COLUMN IF NOT EXISTS record_key text;
CREATE TABLE IF NOT EXISTS unified_push_history (
  id bigserial PRIMARY KEY,
  project_id bigint NOT NULL,
  airtable_record_id text,
  record_key text,
  status text NOT NULL,
  sent_at timestamptz,
  archived_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS unified_push_history_project ON unified_push_history (project_id, archived_at DESC);
`;

const STALE_CLAIM = "10 minutes";
const MAX_ERROR = 2000;

const clip = (value) => String(value ?? "").slice(0, MAX_ERROR);
const iso = (value) => (value ? value.toISOString() : null);

const toPush = (r) => ({
  projectId: String(r.project_id),
  projectName: r.project_name ?? null,
  projectStatus: r.project_status ?? null,
  maker: r.maker_name ?? null,
  status: r.status,
  attempts: r.attempts,
  lastError: r.last_error,
  airtableRecordId: r.airtable_record_id,
  payload: r.payload,
  nextAttemptAt: iso(r.next_attempt_at),
  sentAt: iso(r.sent_at),
  createdAt: iso(r.created_at),
  updatedAt: iso(r.updated_at),
});

class UnifiedStore {
  ready = null;

  async db() {
    const pool = await appStore.db();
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

  async previousRecordId(projectId) {
    const { rows } = await (await this.db()).query(
      "SELECT airtable_record_id FROM unified_push_history WHERE project_id = $1 AND airtable_record_id IS NOT NULL ORDER BY archived_at DESC, id DESC LIMIT 1",
      [projectId],
    );
    return rows[0]?.airtable_record_id ?? null;
  }

  async enqueue(projectId, note = "", client = null, { update = false } = {}) {
    const db = client ?? (await this.db());
    if (client) await this.db();
    if (update) {
      const archived = await db.query(
        `WITH moved AS (
           INSERT INTO unified_push_history (project_id, airtable_record_id, record_key, status, sent_at)
           SELECT project_id, airtable_record_id, record_key, status, sent_at FROM unified_pushes WHERE project_id = $1 AND status IN ('sent', 'dry_run')
           RETURNING 1
         ) SELECT count(*)::int AS n FROM moved`,
        [projectId],
      );
      if (archived.rows[0].n) await db.query("UPDATE unified_pushes SET airtable_record_id = NULL, record_key = NULL, payload = '{}', sent_at = NULL, status = 'cancelled' WHERE project_id = $1", [projectId]);
    }
    const { rows } = await db.query(
      `INSERT INTO unified_pushes (project_id, last_error) VALUES ($1, $2)
       ON CONFLICT (project_id) DO UPDATE SET status = 'pending', attempts = 0, next_attempt_at = now(), claimed_at = NULL,
         last_error = EXCLUDED.last_error, updated_at = now()
       WHERE unified_pushes.status <> 'sending'
       RETURNING *`,
      [projectId, clip(note)],
    );
    return rows[0] ? toPush(rows[0]) : null;
  }

  async retry(projectId, note = "") {
    const { rows } = await (await this.db()).query(
      `UPDATE unified_pushes SET status = 'pending', attempts = 0, next_attempt_at = now(), claimed_at = NULL, last_error = $2, updated_at = now()
       WHERE project_id = $1 AND (status <> 'sending' OR claimed_at < now() - interval '${STALE_CLAIM}')
       RETURNING *`,
      [projectId, clip(note)],
    );
    return rows[0] ? toPush(rows[0]) : null;
  }

  async get(projectId) {
    const { rows } = await (await this.db()).query("SELECT * FROM unified_pushes WHERE project_id = $1", [projectId]);
    return rows[0] ? toPush(rows[0]) : null;
  }

  async list(limit = 200) {
    const { rows } = await (await this.db()).query(
      `SELECT u.*, p.name AS project_name, p.status AS project_status, r.name AS maker_name
       FROM unified_pushes u
       LEFT JOIN projects p ON p.id = u.project_id
       LEFT JOIN rsvps r ON r.slack_id = p.slack_id
       ORDER BY CASE u.status WHEN 'failed' THEN 0 WHEN 'sending' THEN 1 WHEN 'pending' THEN 2 WHEN 'dry_run' THEN 3 ELSE 4 END, u.updated_at DESC
       LIMIT $1`,
      [limit],
    );
    return rows.map(toPush);
  }

  async noteWaiting(note) {
    await (await this.db()).query(
      "UPDATE unified_pushes SET last_error = $1, updated_at = now() WHERE status = 'pending' AND last_error <> $1",
      [clip(note)],
    );
  }

  async claimDue({ dryRun }) {
    const { rows } = await (await this.db()).query(
      `UPDATE unified_pushes SET status = 'sending', claimed_at = date_trunc('milliseconds', clock_timestamp()), updated_at = now()
       WHERE project_id = (
         SELECT project_id FROM unified_pushes
         WHERE ((status = 'pending' OR (status = 'dry_run' AND NOT $1)) AND next_attempt_at <= now())
            OR (status = 'sending' AND claimed_at < now() - interval '${STALE_CLAIM}')
         ORDER BY next_attempt_at, project_id
         LIMIT 1
         FOR UPDATE SKIP LOCKED
       )
       RETURNING *`,
      [dryRun],
    );
    const row = rows[0];
    return row ? { projectId: String(row.project_id), attempts: row.attempts, recordId: row.airtable_record_id, recordKey: row.record_key, claimedAt: row.claimed_at } : null;
  }

  async setRecordKey(claim, recordKey) {
    const { rows } = await (await this.db()).query(
      `UPDATE unified_pushes SET record_key = coalesce(record_key, $3), updated_at = now()
       WHERE project_id = $1 AND status = 'sending' AND claimed_at = $2
       RETURNING record_key`,
      [claim.projectId, claim.claimedAt, recordKey],
    );
    if (!rows[0]?.record_key) throw new Error("lost the claim before the record key was stored");
    return rows[0].record_key;
  }

  async recordHeldElsewhere(projectId, recordId) {
    const { rows } = await (await this.db()).query(
      "SELECT 1 FROM unified_pushes WHERE airtable_record_id = $2 AND project_id <> $1 LIMIT 1",
      [projectId, recordId],
    );
    return rows.length > 0;
  }

  async setRecordId(claim, recordId) {
    const { rowCount } = await (await this.db()).query(
      "UPDATE unified_pushes SET airtable_record_id = $3, updated_at = now() WHERE project_id = $1 AND status = 'sending' AND claimed_at = $2",
      [claim.projectId, claim.claimedAt, recordId],
    );
    return rowCount === 1;
  }

  async finish(claim, { status, error = "", recordId, payload, retryInMs = 0 }) {
    const { rowCount } = await (await this.db()).query(
      `UPDATE unified_pushes SET
         status = $3,
         attempts = attempts + 1,
         last_error = $4,
         airtable_record_id = coalesce($5, airtable_record_id),
         payload = coalesce($6::jsonb, payload),
         next_attempt_at = now() + ($7::double precision * interval '1 millisecond'),
         sent_at = CASE WHEN $3 IN ('sent', 'dry_run') THEN now() ELSE sent_at END,
         claimed_at = NULL,
         updated_at = now()
       WHERE project_id = $1 AND status = 'sending' AND claimed_at = $2`,
      [claim.projectId, claim.claimedAt, status, clip(error), recordId ?? null, payload ? JSON.stringify(payload) : null, retryInMs],
    );
    return rowCount === 1;
  }

  async cancel(projectId, note, client = null) {
    const db = client ?? (await this.db());
    if (client) await this.db();
    const { rows } = await db.query(
      `UPDATE unified_pushes SET
         status = CASE WHEN status = 'sent' THEN status ELSE 'cancelled' END,
         last_error = CASE WHEN status = 'sent'
           THEN 'approval was revoked after record ' || coalesce(airtable_record_id, '?') || ' was sent; fix or remove it in Airtable by hand'
           ELSE $2 END,
         claimed_at = NULL,
         updated_at = now()
       WHERE project_id = $1
       RETURNING *`,
      [projectId, clip(note)],
    );
    return rows[0] ? toPush(rows[0]) : null;
  }
}

const g = globalThis;
export const unifiedStore = (g.__ttyUnifiedStore ??= new UnifiedStore());

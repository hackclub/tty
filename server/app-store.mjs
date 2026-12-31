import { randomBytes } from "node:crypto";
import { REVIEW_SCHEMA, approvedSnapshot } from "./review-schema.mjs";
import { BASE_RATE, formatShells } from "../src/lib/shells.mjs";
import { openFulfilment } from "./sealed.mjs";
import { rsvpStore } from "./rsvp-store.mjs";
import { THESIS_SCHEMA } from "./thesis/schema.mjs";
import { enqueueThesisShip } from "./thesis/ship-enqueue.mjs";
import { thesisMode } from "./thesis/mode.mjs";
import { sealShippingAddress } from "./shipping-details.mjs";

const PASSIVE_REFERRAL_REASON = "referral reward: someone signed up through your link";
const ACTIVE_REFERRAL_REASON = "referral reward: someone you referred got a project approved";
const REFERRAL_REASON = `CASE WHEN ref LIKE 'referral-passive:%' THEN '${PASSIVE_REFERRAL_REASON}' ELSE '${ACTIVE_REFERRAL_REASON}' END`;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS projects (
  id bigserial PRIMARY KEY,
  slack_id text NOT NULL,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  code_url text NOT NULL DEFAULT '',
  demo_url text NOT NULL DEFAULT '',
  hackatime_projects text[] NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'building' CHECK (status IN ('building', 'submitted', 'approved', 'rejected')),
  approved_hours numeric(8, 2) NOT NULL DEFAULT 0 CHECK (approved_hours >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS projects_slack_id ON projects (slack_id);
ALTER TABLE projects ADD COLUMN IF NOT EXISTS used_ai boolean;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS ai_usage text NOT NULL DEFAULT '';
ALTER TABLE projects ADD COLUMN IF NOT EXISTS screenshot_url text NOT NULL DEFAULT '';
ALTER TABLE projects ADD COLUMN IF NOT EXISTS show_in_gallery boolean NOT NULL DEFAULT true;
CREATE TABLE IF NOT EXISTS orders (
  id bigserial PRIMARY KEY,
  slack_id text NOT NULL,
  prize text NOT NULL,
  prize_name text NOT NULL,
  quantity integer NOT NULL CHECK (quantity > 0),
  hours numeric(8, 2) NOT NULL CHECK (hours > 0),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'fulfilled', 'cancelled', 'rejected')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS orders_slack_id ON orders (slack_id);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS rate numeric(8, 2);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS value_cents integer;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS region text;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS ship_country text;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS shipping_address_sealed text;
UPDATE orders SET hours = round(value_cents / 100.0, 2), rate = 1 WHERE rate > 1 AND value_cents > 0;
CREATE TABLE IF NOT EXISTS referral_codes (
  code text PRIMARY KEY,
  slack_id text NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS referrals (
  referred_slack_id text PRIMARY KEY,
  referrer_slack_id text NOT NULL,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS referrals_referrer ON referrals (referrer_slack_id);
ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS is_update boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS baseline_hours numeric(8, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS tracked_baseline numeric(8, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS cycle integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS update_note text NOT NULL DEFAULT '';
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS fulfilment_sealed text,
  ADD COLUMN IF NOT EXISTS status_note text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS dm_status text,
  ADD COLUMN IF NOT EXISTS dm_detail text NOT NULL DEFAULT '';
CREATE TABLE IF NOT EXISTS shell_adjustments (
  id bigserial PRIMARY KEY,
  slack_id text NOT NULL,
  amount numeric(8, 2) NOT NULL CHECK (amount <> 0),
  reason text NOT NULL CHECK (reason <> ''),
  kind text NOT NULL DEFAULT 'manual' CHECK (kind IN ('manual', 'referral_reward', 'correction')),
  created_by text NOT NULL,
  ref text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS shell_adjustments_user ON shell_adjustments (slack_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS shell_adjustments_ref ON shell_adjustments (kind, ref) WHERE ref IS NOT NULL;
CREATE TABLE IF NOT EXISTS bans (
  id bigserial PRIMARY KEY,
  slack_id text NOT NULL,
  reason text NOT NULL,
  banned_by text NOT NULL,
  at timestamptz NOT NULL DEFAULT now(),
  lifted_at timestamptz,
  lifted_by text
);
CREATE UNIQUE INDEX IF NOT EXISTS bans_active ON bans (slack_id) WHERE lifted_at IS NULL;
CREATE TABLE IF NOT EXISTS user_flags (
  id bigserial PRIMARY KEY,
  slack_id text NOT NULL,
  note text NOT NULL,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  cleared_at timestamptz,
  cleared_by text
);
CREATE INDEX IF NOT EXISTS user_flags_user ON user_flags (slack_id, created_at DESC);
CREATE TABLE IF NOT EXISTS app_settings (
  key text PRIMARY KEY,
  value text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS pinned_sha text,
  ADD COLUMN IF NOT EXISTS pinned_branch text,
  ADD COLUMN IF NOT EXISTS pinned_url text,
  ADD COLUMN IF NOT EXISTS pinned_at timestamptz,
  ADD COLUMN IF NOT EXISTS repo_check jsonb,
  ADD COLUMN IF NOT EXISTS claimed_hours numeric(8, 2),
  ADD COLUMN IF NOT EXISTS challenge_slug text,
  ADD COLUMN IF NOT EXISTS challenge_multiplier numeric(4, 2);
ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS shell_rate numeric(6, 2),
  ADD COLUMN IF NOT EXISTS approved_shells numeric(10, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS baseline_shells numeric(10, 2) NOT NULL DEFAULT 0;
UPDATE projects SET shell_rate = ${BASE_RATE}
  WHERE shell_rate IS NULL AND (status <> 'building' OR approved_hours > 0 OR is_update);
UPDATE projects SET approved_shells = round(approved_hours * shell_rate, 2)
  WHERE approved_shells = 0 AND approved_hours > 0 AND shell_rate IS NOT NULL;
UPDATE projects SET baseline_shells = round(baseline_hours * shell_rate, 2)
  WHERE baseline_shells = 0 AND baseline_hours > 0 AND shell_rate IS NOT NULL;
CREATE TABLE IF NOT EXISTS challenges (
  id bigserial PRIMARY KEY,
  slug text NOT NULL UNIQUE,
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  multiplier numeric(4, 2) NOT NULL CHECK (multiplier > 1 AND multiplier <= 3),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at)
);
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'shell_adjustments'::regclass AND conname = 'shell_adjustments_kind_check' AND pg_get_constraintdef(oid) LIKE '%challenge%'
  ) THEN
    ALTER TABLE shell_adjustments DROP CONSTRAINT IF EXISTS shell_adjustments_kind_check;
    ALTER TABLE shell_adjustments ADD CONSTRAINT shell_adjustments_kind_check CHECK (kind IN ('manual', 'referral_reward', 'correction', 'challenge'));
  END IF;
END $$;
UPDATE shell_adjustments SET reason = ${REFERRAL_REASON} WHERE kind = 'referral_reward' AND reason <> ${REFERRAL_REASON};
`;

export const MAX_PROJECTS = 50;
export const ACTIVE_REFERRAL_HOURS = 2;
export const SHIPPABLE_STATUSES = ["building", "changes"];
export const EDITABLE_STATUSES = ["building", "changes"];
const LOCKED_MESSAGES = {
  submitted: "this project is in review and can't be changed",
  approved: "this project is approved and can't be changed",
  rejected: "this project was rejected and can't be changed",
};
export const REFERRAL_CODE = /^[a-z0-9]{8}$/;
const CODE_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

export class StoreError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const hours = (value) => Math.round(Number(value) * 100) / 100;

const shipValues = (ship) => [
  ship.pin?.sha ?? null,
  ship.pin?.branch ?? null,
  ship.pin?.url ?? null,
  ship.repoCheck ? JSON.stringify(ship.repoCheck) : null,
  ship.claimedHours ?? null,
  ship.challengeMultiplier ?? null,
  ship.shellRate ?? null,
];

const REFERRAL_IS_ACTIVE = `(SELECT coalesce(sum(p.approved_hours), 0) FROM projects p
  WHERE p.slack_id = r.referred_slack_id AND (p.status = 'approved' OR p.is_update)) >= $2`;

export const MAX_ADJUSTMENT = 1000;
export const ADJUSTMENT_KINDS = ["manual", "referral_reward", "correction"];

const toAdjustment = (r) => ({
  id: String(r.id),
  amount: hours(r.amount),
  reason: r.reason,
  kind: r.kind,
  createdAt: r.created_at.toISOString(),
});

const toProject = (r) => ({
  id: String(r.id),
  name: r.name,
  description: r.description,
  codeUrl: r.code_url,
  demoUrl: r.demo_url,
  hackatimeProjects: r.hackatime_projects,
  status: r.status,
  approvedHours: hours(r.approved_hours),
  approvedShells: hours(r.approved_shells ?? 0),
  baselineShells: hours(r.baseline_shells ?? 0),
  shellRate: r.shell_rate === null || r.shell_rate === undefined ? null : Number(r.shell_rate),
  usedAi: typeof r.used_ai === "boolean" ? r.used_ai : null,
  aiUsage: r.ai_usage ?? "",
  screenshotUrl: r.screenshot_url ?? "",
  showInGallery: r.show_in_gallery !== false,
  isUpdate: r.is_update === true,
  updates: Math.max(0, (r.cycle ?? 1) - 1),
  updateNote: r.update_note ?? "",
  baselineHours: hours(r.baseline_hours ?? 0),
  trackedBaselineHours: hours(r.tracked_baseline ?? 0),
  pinnedSha: r.pinned_sha ?? null,
  pinnedUrl: r.pinned_url ?? null,
  challengeSlug: r.challenge_slug ?? null,
  challengeMultiplier: r.challenge_multiplier === null || r.challenge_multiplier === undefined ? null : Number(r.challenge_multiplier),
  createdAt: r.created_at.toISOString(),
  updatedAt: r.updated_at.toISOString(),
  ...(typeof r.maker_note === "string" && r.maker_note && { makerNote: r.maker_note }),
});

const toOrder = (r) => ({
  id: String(r.id),
  prize: r.prize,
  prizeName: r.prize_name,
  quantity: r.quantity,
  hours: hours(r.hours),
  shells: hours(r.hours),
  region: r.region ?? null,
  status: r.status,
  statusNote: r.status_note ?? "",
  createdAt: r.created_at.toISOString(),
});

function newCode() {
  const bytes = randomBytes(8);
  return [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
}

const CHANGED_WHILE_CHECKING = "the project changed while it was being checked, ship again";

async function lockedError(db, slackId, id, guarded = false) {
  const { rows } = await db.query("SELECT status, used_ai FROM projects WHERE id = $1 AND slack_id = $2", [id, slackId]);
  const status = rows[0]?.status;
  if (!status) return new StoreError(404, "that project doesn't exist");
  if (SHIPPABLE_STATUSES.includes(status) && rows[0].used_ai === null) return new StoreError(409, "edit the project to say whether you used AI before shipping it");
  if (guarded && SHIPPABLE_STATUSES.includes(status)) return new StoreError(409, CHANGED_WHILE_CHECKING);
  return new StoreError(409, LOCKED_MESSAGES[status] ?? "this project can't be changed right now");
}

export async function balanceWith(client, slackId) {
  const { rows } = await client.query(
    `SELECT
      (SELECT coalesce(sum(approved_shells), 0) FROM projects WHERE slack_id = $1 AND (status = 'approved' OR is_update)) AS approved,
      (SELECT coalesce(sum(amount), 0) FROM shell_adjustments WHERE slack_id = $1) AS adjustments,
      (SELECT coalesce(sum(hours), 0) FROM orders WHERE slack_id = $1 AND status IN ('pending', 'fulfilled')) AS spent`,
    [slackId],
  );
  const approved = hours(rows[0].approved);
  const adjustments = hours(rows[0].adjustments);
  const spent = hours(rows[0].spent);
  return { approved, adjustments, spent, available: hours(approved + adjustments - spent) };
}

export async function lockBalance(client, slackId) {
  await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`tty-orders:${slackId}`]);
}

export async function insertAdjustment(client, { slackId, amount, reason, kind, createdBy, ref = null }) {
  const { rows } = await client.query(
    `INSERT INTO shell_adjustments (slack_id, amount, reason, kind, created_by, ref) VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT DO NOTHING RETURNING *`,
    [slackId, amount, reason, kind, createdBy, ref],
  );
  return rows[0] ?? null;
}

class AppStore {
  ready = null;

  async db() {
    const pool = await rsvpStore.db();
    this.ready ??= pool
      .query(`${SCHEMA}\n${REVIEW_SCHEMA}\n${THESIS_SCHEMA}`)
      .then(() => {})
      .catch((err) => {
        this.ready = null;
        throw err;
      });
    await this.ready;
    return pool;
  }

  async listProjects(slackId) {
    const { rows } = await (await this.db()).query("SELECT * FROM projects WHERE slack_id = $1 ORDER BY created_at DESC", [slackId]);
    return rows.map(toProject);
  }

  async createProject(slackId, fields) {
    const db = await this.db();
    const { rows } = await db.query(
      `INSERT INTO projects (slack_id, name, description, code_url, demo_url, hackatime_projects, used_ai, ai_usage, screenshot_url, show_in_gallery, challenge_slug)
       SELECT $1, $2, $3, $4, $5, $6, $8, $9, $10, $11, $12
       WHERE (SELECT count(*) FROM projects WHERE slack_id = $1) < $7
       RETURNING *`,
      [slackId, fields.name, fields.description, fields.codeUrl, fields.demoUrl, fields.hackatimeProjects, MAX_PROJECTS, fields.usedAi, fields.aiUsage, fields.screenshotUrl ?? "", fields.showInGallery !== false, fields.challengeSlug || null],
    );
    if (!rows[0]) throw new StoreError(409, `you can have at most ${MAX_PROJECTS} projects`);
    return toProject(rows[0]);
  }

  async updateProject(slackId, id, fields) {
    const db = await this.db();
    const { rows } = await db.query(
      `UPDATE projects SET name = $3, description = $4, code_url = $5, demo_url = $6, hackatime_projects = $7, used_ai = $9, ai_usage = $10, screenshot_url = $11, show_in_gallery = $12, challenge_slug = $13,
         challenge_multiplier = CASE WHEN challenge_slug IS DISTINCT FROM $13::text THEN NULL ELSE challenge_multiplier END, updated_at = now()
       WHERE id = $1 AND slack_id = $2 AND status = ANY($8) RETURNING *`,
      [id, slackId, fields.name, fields.description, fields.codeUrl, fields.demoUrl, fields.hackatimeProjects, EDITABLE_STATUSES, fields.usedAi, fields.aiUsage, fields.screenshotUrl ?? "", fields.showInGallery !== false, fields.challengeSlug || null],
    );
    if (!rows[0]) throw await lockedError(db, slackId, id);
    return toProject(rows[0]);
  }

  async setProjectStatus(slackId, id, status, ship = {}, checked = null) {
    if (status !== "submitted") throw new StoreError(400, "you can only ship a project, a reviewer moves it out of review");
    const db = await this.db();
    const query = (runner) => runner.query(
      `UPDATE projects SET status = 'submitted', pinned_sha = $4, pinned_branch = $5, pinned_url = $6, pinned_at = CASE WHEN $4::text IS NULL THEN NULL ELSE now() END,
         repo_check = $7, claimed_hours = $8,
         challenge_multiplier = CASE WHEN is_update THEN NULL ELSE coalesce($9::numeric, challenge_multiplier) END,
         shell_rate = greatest(coalesce(shell_rate, 0), $10::numeric), updated_at = now()
       WHERE id = $1 AND slack_id = $2 AND status = ANY($3) AND used_ai IS NOT NULL AND NOT permanently_rejected
         AND ($11::text IS NULL OR (code_url = $11 AND date_trunc('milliseconds', updated_at) = $12::timestamptz)) RETURNING *`,
      [id, slackId, SHIPPABLE_STATUSES, ...shipValues(ship), checked?.codeUrl ?? null, checked?.updatedAt ?? null],
    );
    const { rows } = thesisMode() ? await this.inTransaction(db, async (client) => {
      const result = await query(client);
      if (result.rows[0]) await enqueueThesisShip(client, result.rows[0]);
      return result;
    }) : await query(db);
    if (!rows[0]) throw await lockedError(db, slackId, id, Boolean(checked));
    return toProject(rows[0]);
  }

  async inTransaction(db, fn) {
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      const out = await fn(client);
      await client.query("COMMIT");
      return out;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  async setGalleryVisibility(slackId, id, show) {
    const { rows } = await (await this.db()).query("UPDATE projects SET show_in_gallery = $3 WHERE id = $1 AND slack_id = $2 RETURNING *", [id, slackId, show]);
    if (!rows[0]) throw new StoreError(404, "that project doesn't exist");
    return toProject(rows[0]);
  }

  async deleteProject(slackId, id) {
    const db = await this.db();
    const { rowCount } = await db.query("DELETE FROM projects WHERE id = $1 AND slack_id = $2 AND status = ANY($3) AND NOT is_update", [id, slackId, EDITABLE_STATUSES]);
    if (rowCount) return;
    const held = await db.query("SELECT 1 FROM projects WHERE id = $1 AND slack_id = $2 AND is_update", [id, slackId]);
    if (held.rows[0]) throw new StoreError(409, "this project has an update in review, so it can't be deleted");
    throw await lockedError(db, slackId, id);
  }

  async shipUpdate(slackId, id, note, ship = {}, checked = null) {
    const client = await (await this.db()).connect();
    try {
      await client.query("BEGIN");
      await lockBalance(client, slackId);
      const { rows } = await client.query("SELECT * FROM projects WHERE id = $1 AND slack_id = $2 FOR UPDATE", [id, slackId]);
      const project = rows[0];
      if (!project) throw new StoreError(404, "that project doesn't exist");
      if (project.status !== "approved" || project.is_update) throw new StoreError(409, "only an approved project can get an update");
      if (project.permanently_rejected) throw new StoreError(409, "this project was rejected permanently, it can't be shipped again");
      if (checked && (project.code_url !== checked.codeUrl || project.updated_at.toISOString() !== checked.updatedAt)) throw new StoreError(409, CHANGED_WHILE_CHECKING);
      const updated = await client.query(
        `UPDATE projects SET status = 'submitted', review_stage = 't1', submitted_at = now(), maker_note = '', review_claimed_by = NULL, review_claimed_at = NULL,
           is_update = true, baseline_hours = approved_hours, baseline_shells = approved_shells, shell_rate = coalesce($9::numeric, shell_rate), cycle = cycle + 1, update_note = $3,
           pinned_sha = $4, pinned_branch = $5, pinned_url = $6, pinned_at = CASE WHEN $4::text IS NULL THEN NULL ELSE now() END,
           repo_check = $7, claimed_hours = $8, challenge_multiplier = NULL, approved_snapshot = ${approvedSnapshot()}, updated_at = now()
         WHERE id = $1 AND slack_id = $2 RETURNING *`,
        [id, slackId, note, ...shipValues(ship).slice(0, 5), ship.shellRate ?? null],
      );
      if (thesisMode()) await enqueueThesisShip(client, updated.rows[0]);
      await client.query("COMMIT");
      return toProject(updated.rows[0]);
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  async balance(slackId) {
    return balanceWith(await this.db(), slackId);
  }

  async listOrders(slackId) {
    const { rows } = await (await this.db()).query("SELECT * FROM orders WHERE slack_id = $1 ORDER BY created_at DESC", [slackId]);
    return rows.map((r) => ({ ...toOrder(r), fulfilmentNote: r.status === "fulfilled" ? openFulfilment(r) : "" }));
  }

  async listAdjustments(slackId) {
    const { rows } = await (await this.db()).query("SELECT * FROM shell_adjustments WHERE slack_id = $1 ORDER BY created_at DESC, id DESC LIMIT 200", [slackId]);
    return rows.map(toAdjustment);
  }

  async placeOrder(slackId, order) {
    const client = await (await this.db()).connect();
    try {
      await client.query("BEGIN");
      await lockBalance(client, slackId);
      const balance = await balanceWith(client, slackId);
      if (order.personLimit != null) {
        const { rows: used } = await client.query(
          "SELECT coalesce(sum(quantity), 0)::int AS n FROM orders WHERE slack_id = $1 AND prize = $2 AND status IN ('pending', 'fulfilled')",
          [slackId, order.prize],
        );
        if (used[0].n + order.quantity > order.personLimit) {
          const left = Math.max(0, order.personLimit - used[0].n);
          throw new StoreError(409, left ? `you can order ${left} more of this` : "you have reached the limit for this prize");
        }
      }
      if (balance.available < order.shells) throw new StoreError(402, `this costs ${formatShells(order.shells)} and you have ${formatShells(balance.available)}`);
      const { rows } = await client.query(
        "INSERT INTO orders (slack_id, prize, prize_name, quantity, hours, rate, value_cents, region, ship_country) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *",
        [slackId, order.prize, order.prizeName, order.quantity, order.shells, order.rate, order.valueCents, order.region ?? null, order.shipCountry ?? null],
      );
      if (order.shippingAddress) {
        const sealed = sealShippingAddress(rows[0].id, slackId, order.shippingAddress);
        await client.query(
          "UPDATE orders SET shipping_address_sealed = $2 WHERE id = $1",
          [rows[0].id, sealed],
        );
      }
      await client.query("COMMIT");
      return { order: toOrder(rows[0]), balance: { ...balance, spent: hours(balance.spent + order.shells), available: hours(balance.available - order.shells) } };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  async cancelOrder(slackId, id) {
    const db = await this.db();
    const { rows } = await db.query(
      "UPDATE orders SET status = 'cancelled' WHERE id = $1 AND slack_id = $2 AND status = 'pending' AND fulfilment_sealed IS NULL RETURNING *",
      [id, slackId],
    );
    if (rows[0]) return toOrder(rows[0]);
    const held = await db.query("SELECT 1 FROM orders WHERE id = $1 AND slack_id = $2 AND status = 'pending' AND fulfilment_sealed IS NOT NULL", [id, slackId]);
    if (held.rows[0]) throw new StoreError(409, "this order is being fulfilled, ask in #tty");
    throw new StoreError(409, "only pending orders can be cancelled");
  }

  async referralCode(slackId) {
    const db = await this.db();
    for (let attempt = 0; attempt < 5; attempt++) {
      const existing = await db.query("SELECT code FROM referral_codes WHERE slack_id = $1", [slackId]);
      if (existing.rows[0]) return existing.rows[0].code;
      await db.query("INSERT INTO referral_codes (code, slack_id) VALUES ($1, $2) ON CONFLICT DO NOTHING", [newCode(), slackId]);
    }
    throw new Error("could not allocate a referral code");
  }

  async recordReferral(referredSlackId, code) {
    if (!REFERRAL_CODE.test(code)) return false;
    const { rowCount } = await (await this.db()).query(
      `INSERT INTO referrals (referred_slack_id, referrer_slack_id)
       SELECT $1, slack_id FROM referral_codes WHERE code = $2 AND slack_id <> $1
       ON CONFLICT DO NOTHING`,
      [referredSlackId, code],
    );
    return rowCount > 0;
  }

  async listReferrals(slackId) {
    const { rows } = await (await this.db()).query(
      `SELECT r.at, coalesce(s.name, 'someone') AS name, ${REFERRAL_IS_ACTIVE} AS active FROM referrals r
       LEFT JOIN rsvps s ON s.slack_id = r.referred_slack_id
       WHERE r.referrer_slack_id = $1 ORDER BY active DESC, r.at DESC`,
      [slackId, ACTIVE_REFERRAL_HOURS],
    );
    return rows.map((r) => ({ name: r.name, at: r.at.toISOString(), active: r.active }));
  }

  async referralEarned(slackId) {
    const { rows } = await (await this.db()).query("SELECT coalesce(sum(amount), 0) AS shells FROM shell_adjustments WHERE slack_id = $1 AND kind = 'referral_reward' AND amount > 0", [slackId]);
    return hours(rows[0].shells);
  }

  async account(slackId) {
    const db = await this.db();
    const [joined, counts, balance, adjustments] = await Promise.all([
      db.query("SELECT at FROM rsvps WHERE slack_id = $1", [slackId]),
      db.query(
        `SELECT
          (SELECT count(*)::int FROM projects WHERE slack_id = $1) AS projects,
          (SELECT count(*)::int FROM projects WHERE slack_id = $1 AND status = 'approved') AS approved_projects,
          (SELECT count(*)::int FROM orders WHERE slack_id = $1 AND status <> 'cancelled') AS orders,
          (SELECT count(*)::int FROM referrals WHERE referrer_slack_id = $1) AS referrals,
          (SELECT count(*)::int FROM referrals r WHERE r.referrer_slack_id = $1 AND ${REFERRAL_IS_ACTIVE}) AS active_referrals`,
        [slackId, ACTIVE_REFERRAL_HOURS],
      ),
      balanceWith(db, slackId),
      this.listAdjustments(slackId),
    ]);
    const c = counts.rows[0];
    return {
      joinedAt: joined.rows[0]?.at.toISOString() ?? null,
      projects: c.projects,
      approvedProjects: c.approved_projects,
      orders: c.orders,
      referrals: c.referrals,
      activeReferrals: c.active_referrals,
      passiveReferrals: c.referrals - c.active_referrals,
      balance,
      adjustments,
    };
  }
}

const g = globalThis;
export const appStore = (g.__ttyAppStorePg ??= new AppStore());

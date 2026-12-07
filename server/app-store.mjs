import { randomBytes } from "node:crypto";
import { formatShells } from "../src/lib/shells.mjs";
import { rsvpStore } from "./rsvp-store.mjs";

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

const REFERRAL_IS_ACTIVE = `(SELECT coalesce(sum(p.approved_hours), 0) FROM projects p
  WHERE p.slack_id = r.referred_slack_id AND p.status = 'approved') >= $2`;

const toProject = (r) => ({
  id: String(r.id),
  name: r.name,
  description: r.description,
  codeUrl: r.code_url,
  demoUrl: r.demo_url,
  hackatimeProjects: r.hackatime_projects,
  status: r.status,
  approvedHours: hours(r.approved_hours),
  usedAi: typeof r.used_ai === "boolean" ? r.used_ai : null,
  aiUsage: r.ai_usage ?? "",
  screenshotUrl: r.screenshot_url ?? "",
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
  rate: r.rate === null || r.rate === undefined ? null : Number(r.rate),
  valueCents: r.value_cents ?? null,
  status: r.status,
  createdAt: r.created_at.toISOString(),
});

function newCode() {
  const bytes = randomBytes(8);
  return [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
}

async function lockedError(db, slackId, id) {
  const { rows } = await db.query("SELECT status, used_ai FROM projects WHERE id = $1 AND slack_id = $2", [id, slackId]);
  const status = rows[0]?.status;
  if (!status) return new StoreError(404, "that project doesn't exist");
  if (SHIPPABLE_STATUSES.includes(status) && rows[0].used_ai === null) return new StoreError(409, "edit the project to say whether you used AI before shipping it");
  return new StoreError(409, LOCKED_MESSAGES[status] ?? "this project can't be changed right now");
}

async function balanceWith(client, slackId) {
  const { rows } = await client.query(
    `SELECT
      (SELECT coalesce(sum(approved_hours), 0) FROM projects WHERE slack_id = $1 AND status = 'approved') AS approved,
      (SELECT coalesce(sum(hours), 0) FROM orders WHERE slack_id = $1 AND status IN ('pending', 'fulfilled')) AS spent`,
    [slackId],
  );
  const approved = hours(rows[0].approved);
  const spent = hours(rows[0].spent);
  return { approved, spent, available: hours(approved - spent) };
}

class AppStore {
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

  async listProjects(slackId) {
    const { rows } = await (await this.db()).query("SELECT * FROM projects WHERE slack_id = $1 ORDER BY created_at DESC", [slackId]);
    return rows.map(toProject);
  }

  async createProject(slackId, fields) {
    const db = await this.db();
    const { rows } = await db.query(
      `INSERT INTO projects (slack_id, name, description, code_url, demo_url, hackatime_projects, used_ai, ai_usage, screenshot_url)
       SELECT $1, $2, $3, $4, $5, $6, $8, $9, $10
       WHERE (SELECT count(*) FROM projects WHERE slack_id = $1) < $7
       RETURNING *`,
      [slackId, fields.name, fields.description, fields.codeUrl, fields.demoUrl, fields.hackatimeProjects, MAX_PROJECTS, fields.usedAi, fields.aiUsage, fields.screenshotUrl ?? ""],
    );
    if (!rows[0]) throw new StoreError(409, `you can have at most ${MAX_PROJECTS} projects`);
    return toProject(rows[0]);
  }

  async updateProject(slackId, id, fields) {
    const db = await this.db();
    const { rows } = await db.query(
      `UPDATE projects SET name = $3, description = $4, code_url = $5, demo_url = $6, hackatime_projects = $7, used_ai = $9, ai_usage = $10, screenshot_url = $11, updated_at = now()
       WHERE id = $1 AND slack_id = $2 AND status = ANY($8) RETURNING *`,
      [id, slackId, fields.name, fields.description, fields.codeUrl, fields.demoUrl, fields.hackatimeProjects, EDITABLE_STATUSES, fields.usedAi, fields.aiUsage, fields.screenshotUrl ?? ""],
    );
    if (!rows[0]) throw await lockedError(db, slackId, id);
    return toProject(rows[0]);
  }

  async setProjectStatus(slackId, id, status) {
    if (status !== "submitted") throw new StoreError(400, "you can only ship a project, a reviewer moves it out of review");
    const db = await this.db();
    const { rows } = await db.query(
      "UPDATE projects SET status = 'submitted', updated_at = now() WHERE id = $1 AND slack_id = $2 AND status = ANY($3) AND used_ai IS NOT NULL RETURNING *",
      [id, slackId, SHIPPABLE_STATUSES],
    );
    if (!rows[0]) throw await lockedError(db, slackId, id);
    return toProject(rows[0]);
  }

  async deleteProject(slackId, id) {
    const db = await this.db();
    const { rowCount } = await db.query("DELETE FROM projects WHERE id = $1 AND slack_id = $2 AND status = ANY($3)", [id, slackId, EDITABLE_STATUSES]);
    if (!rowCount) throw await lockedError(db, slackId, id);
  }

  async balance(slackId) {
    return balanceWith(await this.db(), slackId);
  }

  async listOrders(slackId) {
    const { rows } = await (await this.db()).query("SELECT * FROM orders WHERE slack_id = $1 ORDER BY created_at DESC", [slackId]);
    return rows.map(toOrder);
  }

  async placeOrder(slackId, order) {
    const client = await (await this.db()).connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`tty-orders:${slackId}`]);
      const balance = await balanceWith(client, slackId);
      if (balance.available < order.shells) throw new StoreError(402, `this costs ${formatShells(order.shells)} and you have ${formatShells(balance.available)}`);
      const { rows } = await client.query(
        "INSERT INTO orders (slack_id, prize, prize_name, quantity, hours, rate, value_cents) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *",
        [slackId, order.prize, order.prizeName, order.quantity, order.shells, order.rate, order.valueCents],
      );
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
    const { rows } = await (await this.db()).query(
      "UPDATE orders SET status = 'cancelled' WHERE id = $1 AND slack_id = $2 AND status = 'pending' RETURNING *",
      [id, slackId],
    );
    if (!rows[0]) throw new StoreError(409, "only pending orders can be cancelled");
    return toOrder(rows[0]);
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

  async account(slackId) {
    const db = await this.db();
    const [joined, counts, balance] = await Promise.all([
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
    ]);
    const c = counts.rows[0];
    return {
      joinedAt: joined.rows[0]?.at.toISOString() ?? null,
      projects: c.projects,
      approvedProjects: c.approved_projects,
      orders: c.orders,
      referrals: c.referrals,
      activeReferrals: c.active_referrals,
      balance,
    };
  }
}

const g = globalThis;
export const appStore = (g.__ttyAppStorePg ??= new AppStore());

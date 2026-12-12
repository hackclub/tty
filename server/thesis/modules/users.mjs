import { ADJUSTMENT_KINDS } from "../../app-store.mjs";
import { adminStore } from "../../admin-store.mjs";
import { PLACEHOLDER_NAME } from "../../rsvp-store.mjs";
import { team } from "../../roles.mjs";
import { isSlackId } from "../../slack-invite.mjs";
import { choice, decimal, invalid, notFound, rfc3339, text } from "../fields.mjs";
import { readPii } from "../pii.mjs";
import { EPOCH, activityEntry, balanceParts, iso, orderExtras, orderSummary, pageBody, person, projectExtras, projectSummary, revertShortfall, shells } from "../shape.mjs";

export const meta = { users: { actionOrder: ["list", "get", "ban", "unban", "flag", "unflag", "adjust_balance", "ledger"] } };

const slackParam = (ctx) => {
  const id = ctx.params.id;
  if (id.length > 32 || !isSlackId(id)) throw notFound("No such user.");
  return id;
};

async function requireKnown(slackId) {
  const { rows } = await (await adminStore.db()).query(
    "SELECT 1 FROM rsvps WHERE slack_id = $1 UNION ALL SELECT 1 FROM projects WHERE slack_id = $1 UNION ALL SELECT 1 FROM orders WHERE slack_id = $1 LIMIT 1",
    [slackId],
  );
  if (!rows[0]) throw notFound("No such user.");
}

async function rolesByUser() {
  const { members } = await team();
  return new Map(members.map((m) => [m.slackId, [m.role]]));
}

const userObject = (d, roles) => ({
  ...person(d.user.slackId, d.user.name),
  joined_at: iso(d.user.joinedAt) ?? EPOCH,
  banned: d.user.banned,
  roles: roles.get(d.user.slackId) ?? [],
});

const SORTS = {
  joined: "joined_at DESC, slack_id",
  balance: "available DESC, slack_id",
  approved_hours: "approved_hours DESC, slack_id",
};

async function list(ctx) {
  const db = await adminStore.db();
  const { q, status, sort } = ctx.query;
  const params = [];
  const where = [];
  if (q) {
    params.push(`%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    where.push(`(slack_id ILIKE $${params.length} OR name ILIKE $${params.length})`);
  }
  if (status === "banned") where.push("banned");
  if (status === "active") where.push("NOT banned");
  if (status === "flagged") where.push("flags > 0");
  params.push(ctx.page.limit, ctx.page.offset);
  const { rows } = await db.query(
    `WITH u AS (SELECT slack_id FROM rsvps UNION SELECT slack_id FROM projects UNION SELECT slack_id FROM orders),
      p AS (SELECT slack_id, count(*)::int AS projects, coalesce(sum(approved_shells) FILTER (WHERE status = 'approved' OR is_update), 0) AS approved,
        coalesce(sum(approved_hours) FILTER (WHERE status = 'approved' OR is_update), 0) AS approved_hours FROM projects GROUP BY slack_id),
      a AS (SELECT slack_id, sum(amount) AS adjustments FROM shell_adjustments GROUP BY slack_id),
      o AS (SELECT slack_id, coalesce(sum(hours) FILTER (WHERE status IN ('pending', 'fulfilled')), 0) AS spent FROM orders GROUP BY slack_id),
      fl AS (SELECT slack_id, count(*)::int AS flags FROM user_flags WHERE cleared_at IS NULL GROUP BY slack_id),
      every AS (
        SELECT u.slack_id, s.name,
          coalesce(s.at, (SELECT min(created_at) FROM projects WHERE slack_id = u.slack_id), (SELECT min(created_at) FROM orders WHERE slack_id = u.slack_id)) AS joined_at,
          coalesce(p.projects, 0) AS projects, coalesce(p.approved_hours, 0) AS approved_hours,
          coalesce(p.approved, 0) + coalesce(a.adjustments, 0) - coalesce(o.spent, 0) AS available,
          EXISTS (SELECT 1 FROM bans b WHERE b.slack_id = u.slack_id AND b.lifted_at IS NULL) AS banned, coalesce(fl.flags, 0) AS flags
        FROM u LEFT JOIN rsvps s ON s.slack_id = u.slack_id LEFT JOIN p ON p.slack_id = u.slack_id LEFT JOIN a ON a.slack_id = u.slack_id
          LEFT JOIN o ON o.slack_id = u.slack_id LEFT JOIN fl ON fl.slack_id = u.slack_id)
     SELECT *, count(*) OVER () AS total FROM every ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
     ORDER BY ${SORTS[sort]} LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  const roles = await rolesByUser();
  const data = rows.map((r) => ({
    ...person(r.slack_id, r.name ?? PLACEHOLDER_NAME),
    joined_at: iso(r.joined_at) ?? EPOCH,
    banned: r.banned === true,
    open_flags: r.flags,
    projects: r.projects,
    approved_hours: Math.round(Number(r.approved_hours) * 100) / 100,
    balance: shells(r.available),
    roles: roles.get(r.slack_id) ?? [],
  }));
  return pageBody(data, { ...ctx.page, total: rows[0] ? Number(rows[0].total) : ctx.page.offset === 0 ? 0 : null });
}

async function flagRows(slackId) {
  const { rows } = await (await adminStore.db()).query(
    `SELECT f.id, f.note, f.created_by, f.created_at, f.cleared_at, f.cleared_by, g.name AS by_name, c.name AS cleared_name
     FROM user_flags f LEFT JOIN rsvps g ON g.slack_id = f.created_by LEFT JOIN rsvps c ON c.slack_id = f.cleared_by
     WHERE f.slack_id = $1 ORDER BY f.created_at DESC, f.id DESC LIMIT 50`,
    [slackId],
  );
  return rows.map(flagShape);
}

const flagShape = (r) => ({
  id: String(r.id),
  note: r.note,
  by: person(r.created_by, r.by_name),
  at: iso(r.created_at),
  cleared_at: iso(r.cleared_at),
  cleared_by: r.cleared_by ? person(r.cleared_by, r.cleared_name) : null,
});

async function get(ctx) {
  const slackId = slackParam(ctx);
  const db = await adminStore.db();
  const detail = await adminStore.userDetail(slackId);
  const [roles, balance, flags, orderMeta, projectMeta] = await Promise.all([
    rolesByUser(),
    balanceParts(db, slackId),
    flagRows(slackId),
    orderExtras(db, detail.orders.map((o) => o.id)),
    projectExtras(db, detail.projects.map((p) => p.id)),
  ]);
  const latest = await db.query("SELECT id FROM projects WHERE slack_id = $1 AND (status = 'approved' OR is_update) ORDER BY reviewed_at DESC NULLS LAST, id DESC LIMIT 1", [slackId]);
  const user = userObject(detail, roles);
  if (ctx.pii) user.pii = await readPii(ctx, slackId, `user:${slackId}`, "user");
  const hasReferrals = detail.referralCode || detail.referredBy || detail.referrals.length;
  return {
    user,
    balance,
    bans: detail.bans.map((b) => ({
      id: b.id,
      reason: b.reason,
      by: person(b.bannedBy.slackId, b.bannedBy.name),
      at: b.at,
      lifted_at: b.liftedAt,
      lifted_by: b.liftedBy ? person(b.liftedBy.slackId, b.liftedBy.name) : null,
    })),
    flags,
    projects: detail.projects.map((p) => projectSummary(p, projectMeta.get(p.id))),
    orders: detail.orders.map((o) => orderSummary(o, orderMeta.get(o.id))),
    referrals: hasReferrals ? { code: detail.referralCode, referred_by: detail.referredBy ? person(detail.referredBy.slackId, detail.referredBy.name) : null, referred_count: detail.referrals.length } : null,
    activity: detail.activity.map(activityEntry),
    revert_shortfall: latest.rows[0] ? await revertShortfall(db, latest.rows[0].id) : null,
  };
}

async function moderate(ctx, run) {
  const slackId = slackParam(ctx);
  await requireKnown(slackId);
  ctx.audit = { target: `user:${slackId}`, user: slackId, details: ctx.body.reason ? { reason: ctx.body.reason } : {} };
  return { user: userObject(await run(slackId), await rolesByUser()) };
}

async function ledger(ctx) {
  const slackId = slackParam(ctx);
  await requireKnown(slackId);
  const { rows } = await (await adminStore.db()).query(
    `SELECT a.*, g.name AS by_name, count(*) OVER () AS total FROM shell_adjustments a LEFT JOIN rsvps g ON g.slack_id = a.created_by
     WHERE a.slack_id = $1 ORDER BY a.created_at DESC, a.id DESC LIMIT $2 OFFSET $3`,
    [slackId, ctx.page.limit, ctx.page.offset],
  );
  return pageBody(rows.map(ledgerEntry), { ...ctx.page, total: rows[0] ? Number(rows[0].total) : ctx.page.offset === 0 ? 0 : null });
}

const ledgerEntry = (r) => ({
  id: String(r.id),
  amount: shells(r.amount),
  kind: r.kind,
  reason: r.reason,
  by: r.created_by ? person(r.created_by, r.by_name) : null,
  ref: r.ref ?? null,
  at: iso(r.created_at),
});

export default [
  { method: "GET", pattern: "/users", module: "users", action: "list", list: true, query: { q: text({ max: 100, required: false }), status: choice(["active", "banned", "flagged"], { required: false }), sort: choice(Object.keys(SORTS), { required: false, fallback: "joined" }) }, handler: list },
  { method: "GET", pattern: "/users/:id", module: "users", action: "get", handler: get },
  {
    method: "POST",
    pattern: "/users/:id/ban",
    module: "users",
    action: "ban",
    body: { reason: text({ min: 3, max: 500 }), expires_at: rfc3339({ required: false }) },
    handler(ctx) {
      if (ctx.body.expires_at) throw invalid("Bans in this program do not expire, leave expires_at empty.", "expires_at");
      return moderate(ctx, (slackId) => adminStore.banUser(ctx.actor, slackId, ctx.body.reason));
    },
  },
  { method: "POST", pattern: "/users/:id/unban", module: "users", action: "unban", body: {}, handler: (ctx) => moderate(ctx, (slackId) => adminStore.unbanUser(ctx.actor, slackId)) },
  {
    method: "POST",
    pattern: "/users/:id/flags",
    module: "users",
    action: "flag",
    body: { note: text({ min: 3, max: 500 }) },
    async handler(ctx) {
      const slackId = slackParam(ctx);
      await requireKnown(slackId);
      await adminStore.flagUser(ctx.actor, slackId, ctx.body.note);
      const { rows } = await (await adminStore.db()).query(
        `SELECT f.id, f.note, f.created_by, f.created_at, f.cleared_at, f.cleared_by, g.name AS by_name, NULL AS cleared_name FROM user_flags f LEFT JOIN rsvps g ON g.slack_id = f.created_by
         WHERE f.slack_id = $1 AND f.created_by = $2 ORDER BY f.id DESC LIMIT 1`,
        [slackId, ctx.actor.slackId],
      );
      ctx.audit = { target: `user:${slackId}`, user: slackId, details: { flag: String(rows[0].id) } };
      return { flag: flagShape(rows[0]) };
    },
  },
  {
    method: "DELETE",
    pattern: "/users/:id/flags/:flag_id",
    module: "users",
    action: "unflag",
    async handler(ctx) {
      const slackId = slackParam(ctx);
      if (!/^\d{1,18}$/.test(ctx.params.flag_id)) throw notFound("No such flag.");
      await adminStore.clearFlag(ctx.actor, slackId, ctx.params.flag_id);
      const { rows } = await (await adminStore.db()).query(
        `SELECT f.id, f.note, f.created_by, f.created_at, f.cleared_at, f.cleared_by, g.name AS by_name, c.name AS cleared_name
         FROM user_flags f LEFT JOIN rsvps g ON g.slack_id = f.created_by LEFT JOIN rsvps c ON c.slack_id = f.cleared_by WHERE f.id = $1`,
        [ctx.params.flag_id],
      );
      ctx.audit = { target: `user:${slackId}`, user: slackId, details: { flag: ctx.params.flag_id } };
      return { flag: flagShape(rows[0]) };
    },
  },
  {
    method: "POST",
    pattern: "/users/:id/balance",
    module: "users",
    action: "adjust_balance",
    body: { amount: decimal(), reason: text({ min: 3, max: 500 }), kind: choice(ADJUSTMENT_KINDS.filter((k) => k !== "referral_reward"), { required: false, fallback: "manual" }) },
    async handler(ctx) {
      const slackId = slackParam(ctx);
      const result = await adminStore.adjustShells(ctx.actor, slackId, { amount: ctx.body.amount, reason: ctx.body.reason, kind: ctx.body.kind });
      const db = await adminStore.db();
      ctx.audit = { target: `user:${slackId}`, user: slackId, details: { adjustment: result.adjustment.id, shells: ctx.body.amount } };
      return {
        adjustment: { id: result.adjustment.id, amount: shells(result.adjustment.amount), kind: result.adjustment.kind, reason: result.adjustment.reason, by: person(ctx.actor.slackId, null), ref: null, at: result.adjustment.createdAt },
        balance: await balanceParts(db, slackId),
      };
    },
  },
  { method: "GET", pattern: "/users/:id/ledger", module: "users", action: "ledger", list: true, handler: ledger },
];

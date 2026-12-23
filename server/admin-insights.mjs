import { ACTIVE_REFERRAL_HOURS, StoreError } from "./app-store.mjs";
import { adminStore, PAGE_SIZE } from "./admin-store.mjs";
import { getRates } from "./rates.mjs";
import { queueStageSql, thesisMode } from "./thesis/mode.mjs";
import { listHoursHolds } from "./thesis/hours-hold.mjs";

export const RANGES = { "7d": 7, "30d": 30, all: null };
export const DASHBOARD_RANGES = { "7d": 7, "30d": 30 };
export const SIGNUP_SORTS = {
  joined: "s.at",
  name: "lower(s.name)",
  projects: "projects",
  approved: "approved",
  furthest: "furthest",
};
export const SIGNUP_FILTERS = {
  source: { referred: "r.referrer_slack_id IS NOT NULL", organic: "r.referrer_slack_id IS NULL" },
  project: { yes: "coalesce(p.projects, 0) > 0", no: "coalesce(p.projects, 0) = 0" },
  approved: { yes: "coalesce(p.approved, 0) > 0", no: "coalesce(p.approved, 0) = 0" },
  hackatime: { yes: "t.slack_id IS NOT NULL", no: "t.slack_id IS NULL" },
  identity: { yes: "coalesce(i.complete, false)", no: "NOT coalesce(i.complete, false)" },
};

const CACHE_MS = 30_000;
const MAX_DAYS = 730;
const EXPORT_LIMIT = 20_000;
const BURST_SIGNUPS = 5;
const STALE_QUEUE_HOURS = 72;
const STALE_ORDER_DAYS = 7;

const hours = (value) => Math.round(Number(value ?? 0) * 100) / 100;
const iso = (value) => (value ? value.toISOString() : null);
const own = (table, key, fallback) => (typeof key === "string" && Object.hasOwn(table, key) ? table[key] : fallback);
const like = (q) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
const utcDay = (column) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`;
const FROM_START = "($1::date::timestamp AT TIME ZONE 'UTC')";
const DAYS = "WITH days AS (SELECT to_char(d, 'YYYY-MM-DD') AS day FROM generate_series($1::date, $2::date, interval '1 day') AS d)";

const ORDER_VALUE = `coalesce(value_cents, round(hours * 100))`;

const furthest = () => `max(CASE
  WHEN status = 'approved' THEN 6
  WHEN status = 'submitted' AND ${queueStageSql()} = 't2' THEN 5
  WHEN status = 'submitted' THEN 4
  WHEN status = 'changes' THEN 3
  WHEN status = 'rejected' THEN 2
  ELSE 1 END)`;
export const FURTHEST_LABELS = ["none", "building", "rejected", "changes", "t1", "t2", "approved"];

const projectTotals = () => `SELECT slack_id, count(*)::int AS projects,
  coalesce(sum(approved_hours) FILTER (WHERE status = 'approved' OR is_update), 0) AS approved,
  ${furthest()} AS furthest
  FROM projects GROUP BY slack_id`;

const cache = new Map();

function cached(key, load) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.promise;
  const promise = load();
  cache.set(key, { at: Date.now(), promise });
  promise.catch(() => cache.delete(key));
  return promise;
}

async function period(db, range) {
  const { rows } = await db.query(
    `SELECT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS today,
       (SELECT to_char(min(at) AT TIME ZONE 'UTC', 'YYYY-MM-DD') FROM rsvps) AS first`,
  );
  const today = rows[0].today;
  const back = (days) => new Date(Date.parse(`${today}T00:00:00Z`) - (days - 1) * 86_400_000).toISOString().slice(0, 10);
  const days = own(RANGES, range, 0);
  if (days) return { start: back(days), end: today };
  const first = rows[0].first ?? back(30);
  const earliest = back(MAX_DAYS);
  return { start: first < earliest ? earliest : first < back(7) ? first : back(7), end: today };
}

function changeOf(current, previous) {
  if (!previous) return current ? { kind: "new", pct: null } : { kind: "flat", pct: 0 };
  const pct = Math.round(((current - previous) / previous) * 100);
  return { kind: pct === 0 ? "flat" : pct > 0 ? "up" : "down", pct };
}

async function tableExists(db, name) {
  const { rows } = await db.query("SELECT to_regclass($1) IS NOT NULL AS found", [name]);
  return rows[0].found;
}

export function analytics(range) {
  return cached(`analytics:${range}`, async () => {
    const db = await adminStore.db();
    const { start, end } = await period(db, range);
    const args = [start, end];
    const [signups, signupsBefore, projects, earned, spent, before, prizes, reviews, waits, decisions, funnel, rates, settings] = await Promise.all([
      db.query(
        `${DAYS}, s AS (
           SELECT ${utcDay("x.at")} AS day, f.referred_slack_id IS NOT NULL AS referred
           FROM rsvps x LEFT JOIN referrals f ON f.referred_slack_id = x.slack_id WHERE x.at >= ${FROM_START})
         SELECT days.day, count(s.day)::int AS signups, (count(s.day) FILTER (WHERE s.referred))::int AS referred
         FROM days LEFT JOIN s ON s.day = days.day GROUP BY days.day ORDER BY days.day`,
        args,
      ),
      db.query(`SELECT count(*)::int AS n FROM rsvps WHERE at < ${FROM_START}`, [start]),
      db.query(
        `${DAYS}, p AS (SELECT ${utcDay("created_at")} AS day, status, ${queueStageSql()} AS stage FROM projects WHERE created_at >= ${FROM_START})
         SELECT days.day,
           (count(p.day) FILTER (WHERE p.status = 'building'))::int AS building,
           (count(p.day) FILTER (WHERE p.status = 'submitted' AND p.stage <> 't2'))::int AS t1,
           (count(p.day) FILTER (WHERE p.status = 'submitted' AND p.stage = 't2'))::int AS t2,
           (count(p.day) FILTER (WHERE p.status = 'changes'))::int AS changes,
           (count(p.day) FILTER (WHERE p.status = 'approved'))::int AS approved,
           (count(p.day) FILTER (WHERE p.status = 'rejected'))::int AS rejected
         FROM days LEFT JOIN p ON p.day = days.day GROUP BY days.day ORDER BY days.day`,
        args,
      ),
      db.query(
        `${DAYS}, e AS (SELECT ${utcDay("reviewed_at")} AS day, approved_shells FROM projects WHERE status = 'approved' AND reviewed_at >= ${FROM_START})
         SELECT days.day, coalesce(sum(e.approved_shells), 0) AS hours FROM days LEFT JOIN e ON e.day = days.day GROUP BY days.day ORDER BY days.day`,
        args,
      ),
      db.query(
        `${DAYS}, o AS (SELECT ${utcDay("created_at")} AS day, hours, ${ORDER_VALUE} AS cents FROM orders WHERE status IN ('pending', 'fulfilled') AND created_at >= ${FROM_START})
         SELECT days.day, coalesce(sum(o.hours), 0) AS shells, coalesce(sum(o.cents), 0)::int AS cents, count(o.day)::int AS orders
         FROM days LEFT JOIN o ON o.day = days.day GROUP BY days.day ORDER BY days.day`,
        args,
      ),
      db.query(
        `SELECT
           (SELECT coalesce(sum(approved_shells), 0) FROM projects WHERE status = 'approved' AND (reviewed_at IS NULL OR reviewed_at < ${FROM_START})) AS earned,
           (SELECT coalesce(sum(hours), 0) FROM orders WHERE status IN ('pending', 'fulfilled') AND created_at < ${FROM_START}) AS spent`,
        [start],
      ),
      db.query(
        `SELECT prize, prize_name, count(*)::int AS orders, sum(quantity)::int AS quantity, sum(hours) AS shells, sum(${ORDER_VALUE})::int AS cents
         FROM orders WHERE status IN ('pending', 'fulfilled') AND created_at >= ${FROM_START}
         GROUP BY prize, prize_name ORDER BY cents DESC, orders DESC LIMIT 10`,
        [start],
      ),
      db.query(
        `${DAYS}, r AS (SELECT ${utcDay("created_at")} AS day, stage FROM project_reviews WHERE decision <> 'reverted' AND created_at >= ${FROM_START})
         SELECT days.day, (count(r.day) FILTER (WHERE r.stage = 't1'))::int AS t1, (count(r.day) FILTER (WHERE r.stage = 't2'))::int AS t2
         FROM days LEFT JOIN r ON r.day = days.day GROUP BY days.day ORDER BY days.day`,
        args,
      ),
      db.query(
        `SELECT stage, count(*)::int AS n,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM created_at - queued_since)) AS median
         FROM project_reviews
         WHERE decision <> 'reverted' AND queued_since IS NOT NULL AND created_at >= ${FROM_START}
         GROUP BY stage`,
        [start],
      ),
      db.query(
        `SELECT stage, decision, count(*)::int AS n FROM project_reviews WHERE created_at >= ${FROM_START} GROUP BY stage, decision`,
        [start],
      ),
      db.query(
        `WITH cohort AS (SELECT slack_id FROM rsvps WHERE at >= ${FROM_START}),
           p AS (SELECT slack_id, bool_or(status <> 'building' OR submitted_at IS NOT NULL) AS shipped, bool_or(status = 'approved') AS approved FROM projects GROUP BY slack_id),
           t1 AS (SELECT DISTINCT p.slack_id FROM project_reviews r JOIN projects p ON p.id = r.project_id WHERE r.stage = 't1' AND r.decision = 'approved')
         SELECT count(*)::int AS signed_up,
           (count(*) FILTER (WHERE p.slack_id IS NOT NULL))::int AS created,
           (count(*) FILTER (WHERE t.slack_id IS NOT NULL))::int AS hackatime,
           (count(*) FILTER (WHERE p.shipped))::int AS shipped,
           (count(*) FILTER (WHERE t1.slack_id IS NOT NULL OR p.approved))::int AS passed_t1,
           (count(*) FILTER (WHERE p.approved))::int AS approved
         FROM cohort c
           LEFT JOIN p ON p.slack_id = c.slack_id
           LEFT JOIN hackatime_tokens t ON t.slack_id = c.slack_id
           LEFT JOIN t1 ON t1.slack_id = c.slack_id`,
        [start],
      ),
      db.query(
        `SELECT shell_rate AS rate, count(*)::int AS projects, sum(approved_shells) AS shells
         FROM projects WHERE status = 'approved' AND shell_rate IS NOT NULL AND reviewed_at >= ${FROM_START} GROUP BY 1 ORDER BY 1`,
        [start],
      ),
      getRates(),
    ]);
    const f = funnel.rows[0];
    const median = (stage) => {
      const row = waits.rows.find((r) => r.stage === stage);
      return row ? { seconds: Math.round(Number(row.median)), reviews: row.n } : { seconds: null, reviews: 0 };
    };
    const referred = signups.rows.reduce((sum, r) => sum + r.referred, 0);
    const total = signups.rows.reduce((sum, r) => sum + r.signups, 0);
    return {
      range,
      start,
      end,
      generatedAt: new Date().toISOString(),
      signups: {
        before: signupsBefore.rows[0].n,
        days: signups.rows.map((r) => ({ day: r.day, signups: r.signups, referred: r.referred, organic: r.signups - r.referred })),
      },
      referralShare: { referred, organic: total - referred },
      projects: projects.rows,
      shells: {
        earnedBefore: hours(before.rows[0].earned),
        spentBefore: hours(before.rows[0].spent),
        days: earned.rows.map((r, i) => ({ day: r.day, earned: hours(r.hours), spent: hours(spent.rows[i].shells), cents: spent.rows[i].cents, orders: spent.rows[i].orders })),
      },
      prizes: prizes.rows.map((r) => ({ prize: r.prize, name: r.prize_name, orders: r.orders, quantity: r.quantity, shells: hours(r.shells), cents: r.cents })),
      rates: rates.rows.map((r) => ({
        rate: Number(r.rate),
        kind: Number(r.rate) === settings.baseRate ? "base" : "other",
        projects: r.projects,
        shells: hours(r.shells),
      })),
      baseRate: settings.baseRate,
      reviews: {
        days: reviews.rows,
        medians: { t1: median("t1"), t2: median("t2") },
        decisions: decisions.rows,
      },
      funnel: [
        { key: "signed_up", label: "Signed up", n: f.signed_up },
        { key: "created", label: "Created a project", n: f.created },
        { key: "hackatime", label: "Connected Hackatime", n: f.hackatime },
        { key: "shipped", label: "Shipped", n: f.shipped },
        { key: "passed_t1", label: "Passed T1", n: f.passed_t1 },
        { key: "approved", label: "Approved at T2", n: f.approved },
      ],
    };
  });
}

export function dashboard(range) {
  return cached(`dashboard:${range}`, async () => {
    const db = await adminStore.db();
    const days = own(DASHBOARD_RANGES, range, DASHBOARD_RANGES["7d"]);
    const window = [`${days} days`, `${days * 2} days`];
    const unified = await tableExists(db, "unified_pushes");
    const shipFailures = thesisMode() && (await tableExists(db, "thesis_ships"));
    const [metrics, queues, trend, oldest, activity, failedDms, pushes, referrers, shipFailed, hoursHeld] = await Promise.all([
      db.query(
        `SELECT
           (SELECT count(*) FROM rsvps WHERE at >= now() - $1::interval)::int AS signups,
           (SELECT count(*) FROM rsvps WHERE at >= now() - $2::interval AND at < now() - $1::interval)::int AS signups_prev,
           (SELECT count(*) FROM projects WHERE submitted_at >= now() - $1::interval)::int AS shipped,
           (SELECT count(*) FROM projects WHERE submitted_at >= now() - $2::interval AND submitted_at < now() - $1::interval)::int AS shipped_prev,
           (SELECT count(*) FROM project_reviews WHERE stage = 't2' AND decision = 'approved' AND created_at >= now() - $1::interval)::int AS approved,
           (SELECT count(*) FROM project_reviews WHERE stage = 't2' AND decision = 'approved' AND created_at >= now() - $2::interval AND created_at < now() - $1::interval)::int AS approved_prev,
           (SELECT coalesce(sum(approved_hours), 0) FROM project_reviews WHERE stage = 't2' AND decision = 'approved' AND created_at >= now() - $1::interval) AS hours,
           (SELECT coalesce(sum(approved_hours), 0) FROM project_reviews WHERE stage = 't2' AND decision = 'approved' AND created_at >= now() - $2::interval AND created_at < now() - $1::interval) AS hours_prev,
           (SELECT coalesce(sum(hours), 0) FROM orders WHERE status IN ('pending', 'fulfilled') AND created_at >= now() - $1::interval) AS spent,
           (SELECT coalesce(sum(hours), 0) FROM orders WHERE status IN ('pending', 'fulfilled') AND created_at >= now() - $2::interval AND created_at < now() - $1::interval) AS spent_prev,
           (SELECT count(*) FROM orders WHERE status <> 'cancelled' AND created_at >= now() - $1::interval)::int AS orders,
           (SELECT count(*) FROM orders WHERE status <> 'cancelled' AND created_at >= now() - $2::interval AND created_at < now() - $1::interval)::int AS orders_prev`,
        window,
      ),
      db.query(
        `SELECT
           (count(*) FILTER (WHERE status = 'submitted' AND ${queueStageSql()} = 't1'))::int AS t1,
           min(coalesce(submitted_at, updated_at)) FILTER (WHERE status = 'submitted' AND ${queueStageSql()} = 't1') AS t1_oldest,
           (count(*) FILTER (WHERE status = 'submitted' AND ${queueStageSql()} = 'fraud'))::int AS fraud,
           (count(*) FILTER (WHERE status = 'submitted' AND ${queueStageSql()} = 't2'))::int AS t2,
           min(coalesce(submitted_at, updated_at)) FILTER (WHERE status = 'submitted' AND ${queueStageSql()} = 't2') AS t2_oldest,
           (count(*) FILTER (WHERE status = 'changes'))::int AS changes
         FROM projects WHERE status IN ('submitted', 'changes')`,
      ),
      db.query(
        `WITH days AS (SELECT to_char(d, 'YYYY-MM-DD') AS day FROM generate_series((now() AT TIME ZONE 'UTC')::date - ($1::int - 1), (now() AT TIME ZONE 'UTC')::date, interval '1 day') AS d),
           s AS (SELECT ${utcDay("at")} AS day FROM rsvps WHERE at >= now() - make_interval(days => $1::int + 1)),
           p AS (SELECT ${utcDay("submitted_at")} AS day FROM projects WHERE submitted_at >= now() - make_interval(days => $1::int + 1))
         SELECT days.day, (SELECT count(*) FROM s WHERE s.day = days.day)::int AS signups, (SELECT count(*) FROM p WHERE p.day = days.day)::int AS shipped
         FROM days ORDER BY days.day`,
        [Math.max(days, 14)],
      ),
      db.query(
        `SELECT
           (SELECT count(*) FROM orders WHERE status = 'pending')::int AS pending,
           (SELECT coalesce(sum(hours), 0) FROM orders WHERE status = 'pending') AS pending_shells,
           (SELECT min(created_at) FROM orders WHERE status = 'pending') AS pending_oldest`,
      ),
      db.query(
        `SELECT l.*, s.name AS user_name FROM admin_log l LEFT JOIN rsvps s ON s.slack_id = l.user_slack_id
         ORDER BY l.at DESC, l.id DESC LIMIT 10`,
      ),
      db.query("SELECT count(DISTINCT project_id)::int AS n FROM project_reviews WHERE dm_status = 'failed' AND created_at >= now() - interval '30 days'"),
      unified ? db.query("SELECT (count(*) FILTER (WHERE status = 'failed'))::int AS failed, (count(*) FILTER (WHERE status = 'pending'))::int AS pending FROM unified_pushes") : null,
      referralLeaders(db),
      shipFailures
        ? db.query(
            `SELECT count(*)::int AS n, min(t.updated_at) AS oldest FROM thesis_ships t JOIN projects p ON p.id = t.project_id
             WHERE t.status = 'failed' ${process.env.NODE_ENV === "production" ? "AND p.slack_id !~ '^UFAKE'" : ""}`,
          )
        : null,
      listHoursHolds({ limit: 1 }),
    ]);
    const m = metrics.rows[0];
    const metric = (key, label, value, previous, unit) => ({ key, label, value, previous, unit, change: changeOf(value, previous) });
    const q = queues.rows[0];
    const o = oldest.rows[0];
    const ageHours = (at) => (at ? (Date.now() - at.getTime()) / 3_600_000 : 0);
    const flagged = referrers.filter((r) => r.flags.length);
    const attention = [
      q.t1 && {
        key: "t1",
        label: "T1 review",
        count: q.t1,
        since: iso(q.t1_oldest),
        severity: ageHours(q.t1_oldest) > STALE_QUEUE_HOURS ? "urgent" : "watch",
        href: "/review?tab=t1",
      },
      q.t2 && {
        key: "t2",
        label: "T2 review",
        count: q.t2,
        since: iso(q.t2_oldest),
        severity: ageHours(q.t2_oldest) > STALE_QUEUE_HOURS ? "urgent" : "watch",
        href: "/review?tab=t2",
      },
      o.pending && {
        key: "orders",
        label: "Pending orders",
        count: o.pending,
        shells: hours(o.pending_shells),
        since: iso(o.pending_oldest),
        severity: ageHours(o.pending_oldest) > STALE_ORDER_DAYS * 24 ? "urgent" : "watch",
        href: "/orders?status=pending",
      },
      pushes?.rows[0].failed && { key: "unified", label: "Failed Unified pushes", count: pushes.rows[0].failed, severity: "urgent", href: "/unified?status=failed" },
      shipFailed?.rows[0].n && { key: "thesis_ship_failed", label: "Ships not sent to Thesis", count: shipFailed.rows[0].n, since: iso(shipFailed.rows[0].oldest), severity: "urgent", href: "/submissions/failed" },
      hoursHeld.total && { key: "hours_held", label: "Approvals held above tracked hours", count: hoursHeld.total, since: iso(hoursHeld.oldest), severity: "urgent", href: "/projects/hours-holds" },
      failedDms.rows[0].n && { key: "dms", label: "Failed Slack DMs", count: failedDms.rows[0].n, severity: "watch", href: "/review?tab=all&dm=failed" },
      flagged.length && { key: "referrals", label: "Referrers with odd patterns", count: flagged.length, severity: "watch", href: "/referrals?flagged=1" },
    ]
      .filter(Boolean)
      .sort((a, b) => (a.severity === b.severity ? 0 : a.severity === "urgent" ? -1 : 1));
    return {
      range,
      generatedAt: new Date().toISOString(),
      metrics: [
        metric("signups", "Signups", m.signups, m.signups_prev, "count"),
        metric("shipped", "Projects shipped", m.shipped, m.shipped_prev, "count"),
        metric("approved", "Projects approved", m.approved, m.approved_prev, "count"),
        metric("hours", "Hours approved", hours(m.hours), hours(m.hours_prev), "hours"),
        metric("spent", "Shells spent", hours(m.spent), hours(m.spent_prev), "shells"),
        metric("orders", "Orders placed", m.orders, m.orders_prev, "count"),
      ],
      queues: { t1: q.t1, fraud: q.fraud, t2: q.t2, changes: q.changes, orders: o.pending, unified: pushes ? pushes.rows[0] : null, thesisShipFailed: shipFailed ? shipFailed.rows[0].n : null },
      attention,
      trend: trend.rows,
      activity: activity.rows.map((r) => ({
        id: String(r.id),
        actor: { slackId: r.actor_slack_id, name: r.actor_name },
        action: r.action,
        target: r.target,
        user: r.user_slack_id ? { slackId: r.user_slack_id, name: r.user_name ?? null } : null,
        details: r.details ?? {},
        at: iso(r.at),
      })),
    };
  });
}

function signupWhere({ q, filters }) {
  const where = [];
  const params = [];
  if (q) {
    params.push(like(q));
    where.push(`(s.name ILIKE $${params.length} OR s.slack_id ILIKE $${params.length} OR rs.name ILIKE $${params.length})`);
  }
  for (const [name, options] of Object.entries(SIGNUP_FILTERS)) {
    const clause = own(options, filters[name], "");
    if (clause) where.push(clause);
  }
  return { filter: where.length ? `WHERE ${where.join(" AND ")}` : "", params };
}

const SIGNUP_FROM = `FROM rsvps s
  LEFT JOIN referrals r ON r.referred_slack_id = s.slack_id
  LEFT JOIN rsvps rs ON rs.slack_id = r.referrer_slack_id
  LEFT JOIN (${projectTotals()}) p ON p.slack_id = s.slack_id
  LEFT JOIN hackatime_tokens t ON t.slack_id = s.slack_id
  LEFT JOIN identities i ON i.slack_id = s.slack_id`;

const SIGNUP_COLUMNS = `s.slack_id, s.name, s.at, r.referrer_slack_id, rs.name AS referrer_name,
  coalesce(p.projects, 0) AS projects, coalesce(p.approved, 0) AS approved, coalesce(p.furthest, 0) AS furthest,
  t.slack_id IS NOT NULL AS hackatime, i.slack_id IS NOT NULL AS identity_stored, coalesce(i.complete, false) AS identity_complete`;

const toSignup = (r) => ({
  slackId: r.slack_id,
  name: r.name ?? null,
  joinedAt: iso(r.at),
  referredBy: r.referrer_slack_id ? { slackId: r.referrer_slack_id, name: r.referrer_name ?? null } : null,
  projects: r.projects,
  approvedHours: hours(r.approved),
  furthest: own(FURTHEST_LABELS, r.furthest, "none"),
  hackatime: r.hackatime,
  identity: r.identity_complete ? "complete" : r.identity_stored ? "incomplete" : "missing",
});

export async function listSignups({ q, sort, dir, filters, offset }) {
  const db = await adminStore.db();
  const { filter, params } = signupWhere({ q, filters });
  const order = `${own(SIGNUP_SORTS, sort, SIGNUP_SORTS.joined)} ${dir === "asc" ? "ASC" : "DESC"} NULLS LAST, s.slack_id`;
  const [rows, total] = await Promise.all([
    db.query(`SELECT ${SIGNUP_COLUMNS} ${SIGNUP_FROM} ${filter} ORDER BY ${order} LIMIT ${PAGE_SIZE} OFFSET ${offset}`, params),
    db.query(`SELECT count(*)::int AS n ${SIGNUP_FROM} ${filter}`, params),
  ]);
  return { signups: rows.rows.map(toSignup), total: total.rows[0].n, pageSize: PAGE_SIZE };
}

const csvCell = (value) => {
  let text = value === null || value === undefined ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

const toCsv = (header, rows) => `${[header.join(","), ...rows.map((row) => row.map(csvCell).join(","))].join("\r\n")}\r\n`;

export async function referralsExport(actor) {
  const db = await adminStore.db();
  const leaders = await referralLeaders(db);
  const header = ["slack_id", "name", "code", "referrals", "active", "passive", "shells_earned_passive", "shells_earned_active", "latest"];
  const rows = leaders.map((r) => [r.slackId, r.name, r.code, r.referrals, r.active, r.passive, r.earnedPassive, r.earnedActive, r.latest]);
  await db.query(
    "INSERT INTO admin_log (actor_slack_id, actor_name, action, target, user_slack_id, details) VALUES ($1, $2, 'referrals.export', 'referrals', NULL, $3)",
    [actor.slackId, actor.name, JSON.stringify({ rows: leaders.length })],
  );
  return { header, rows };
}

export async function referralsCsv(actor) {
  const { header, rows } = await referralsExport(actor);
  return toCsv(header, rows);
}

export async function signupsExport(actor, { q, sort, dir, filters }) {
  const db = await adminStore.db();
  const { filter, params } = signupWhere({ q, filters });
  const order = `${own(SIGNUP_SORTS, sort, SIGNUP_SORTS.joined)} ${dir === "asc" ? "ASC" : "DESC"} NULLS LAST, s.slack_id`;
  const { rows } = await db.query(`SELECT ${SIGNUP_COLUMNS} ${SIGNUP_FROM} ${filter} ORDER BY ${order} LIMIT ${EXPORT_LIMIT + 1}`, params);
  if (rows.length > EXPORT_LIMIT) throw new StoreError(413, `that's more than ${EXPORT_LIMIT} rows, narrow the filters first`);
  const header = ["slack_id", "name", "joined_at", "source", "referred_by_slack_id", "referred_by_name", "projects", "furthest_project", "approved_hours", "hackatime_connected", "identity"];
  const lines = rows.map((r) => {
    const s = toSignup(r);
    return [s.slackId, s.name, s.joinedAt, s.referredBy ? "referred" : "organic", s.referredBy?.slackId, s.referredBy?.name, s.projects, s.furthest, s.approvedHours, s.hackatime ? "yes" : "no", s.identity];
  });
  await db.query(
    "INSERT INTO admin_log (actor_slack_id, actor_name, action, target, user_slack_id, details) VALUES ($1, $2, 'signups.export', 'signups', NULL, $3)",
    [actor.slackId, actor.name, JSON.stringify({ rows: rows.length, q: q || undefined, filters, sort, dir })],
  );
  return { header, rows: lines };
}

export async function signupsCsv(actor, query) {
  const { header, rows } = await signupsExport(actor, query);
  return toCsv(header, rows);
}

async function referralLeaders(db) {
  const { rows } = await db.query(
    `WITH approved AS (SELECT slack_id, sum(approved_hours) AS hours FROM projects WHERE status = 'approved' OR is_update GROUP BY slack_id),
       made AS (SELECT slack_id, count(*)::int AS n FROM projects GROUP BY slack_id),
       earned AS (
         SELECT slack_id, coalesce(sum(amount) FILTER (WHERE ref LIKE 'referral-passive:%'), 0) AS passive, coalesce(sum(amount) FILTER (WHERE ref NOT LIKE 'referral-passive:%'), 0) AS active
         FROM shell_adjustments WHERE kind = 'referral_reward' AND amount > 0 GROUP BY slack_id),
       ref AS (
         SELECT r.referrer_slack_id, r.referred_slack_id, r.at, lower(trim(coalesce(s.name, ''))) AS name,
           coalesce(a.hours, 0) AS hours, coalesce(m.n, 0) AS projects,
           count(*) OVER (PARTITION BY r.referrer_slack_id ORDER BY r.at RANGE BETWEEN CURRENT ROW AND interval '1 hour' FOLLOWING) AS hour_window
         FROM referrals r
           LEFT JOIN rsvps s ON s.slack_id = r.referred_slack_id
           LEFT JOIN approved a ON a.slack_id = r.referred_slack_id
           LEFT JOIN made m ON m.slack_id = r.referred_slack_id)
     SELECT ref.referrer_slack_id, rs.name, c.code, count(*)::int AS referrals,
       (count(*) FILTER (WHERE ref.hours >= $1))::int AS active,
       (count(*) FILTER (WHERE ref.projects = 0 AND ref.at < now() - interval '7 days'))::int AS idle_week,
       (count(*) FILTER (WHERE ref.at < now() - interval '7 days'))::int AS older_week,
       max(ref.hour_window)::int AS burst,
       (count(*) FILTER (WHERE ref.name <> '') - count(DISTINCT nullif(ref.name, '')))::int AS shared_names,
       coalesce(sum(ref.hours), 0) AS hours, max(ref.at) AS latest, min(ref.at) AS first,
       coalesce(max(e.passive), 0) AS earned_passive, coalesce(max(e.active), 0) AS earned_active
     FROM ref LEFT JOIN rsvps rs ON rs.slack_id = ref.referrer_slack_id LEFT JOIN referral_codes c ON c.slack_id = ref.referrer_slack_id LEFT JOIN earned e ON e.slack_id = ref.referrer_slack_id
     GROUP BY ref.referrer_slack_id, rs.name, c.code
     ORDER BY active DESC, referrals DESC, first ASC`,
    [ACTIVE_REFERRAL_HOURS],
  );
  return rows.map((r) => {
    const flags = [];
    if (r.burst >= BURST_SIGNUPS) flags.push({ code: "BURST", title: `${r.burst} signups within an hour`, detail: "Many accounts joined through this link in a short window." });
    if (r.older_week >= 5 && r.idle_week / r.older_week >= 0.8) {
      flags.push({ code: "IDLE", title: `${r.idle_week} of ${r.older_week} idle after a week`, detail: "Most referred accounts older than a week haven't created a project." });
    }
    if (r.referrals >= 10 && r.active === 0) flags.push({ code: "NO_ACTIVE", title: `${r.referrals} referrals, none active`, detail: `Nobody they referred has ${ACTIVE_REFERRAL_HOURS}h approved yet.` });
    if (r.shared_names >= 2) flags.push({ code: "SHARED_NAMES", title: `${r.shared_names} repeated names`, detail: "Several referred accounts use the same display name." });
    return {
      slackId: r.referrer_slack_id,
      name: r.name ?? null,
      code: r.code ?? null,
      referrals: r.referrals,
      active: r.active,
      passive: r.referrals - r.active,
      earnedPassive: hours(r.earned_passive),
      earnedActive: hours(r.earned_active),
      hours: hours(r.hours),
      latest: iso(r.latest),
      flags,
    };
  });
}

export function referralOverview({ flagged = false, q = "", offset = 0 } = {}) {
  return cached(`referrals:${flagged}:${q}:${offset}`, async () => {
    const db = await adminStore.db();
    const [all, totals, daily] = await Promise.all([
      referralLeaders(db),
      db.query(
        `WITH approved AS (SELECT slack_id, sum(approved_hours) AS hours FROM projects WHERE status = 'approved' OR is_update GROUP BY slack_id)
         SELECT (SELECT count(*) FROM referral_codes)::int AS codes,
           (SELECT count(*) FROM referrals)::int AS referrals,
           (SELECT count(DISTINCT referrer_slack_id) FROM referrals)::int AS referrers,
           (SELECT count(*) FROM referrals r JOIN approved a ON a.slack_id = r.referred_slack_id WHERE a.hours >= $1)::int AS active,
           (SELECT count(*) FROM rsvps)::int AS signups,
           (SELECT coalesce(sum(amount), 0) FROM shell_adjustments WHERE kind = 'referral_reward' AND amount > 0 AND ref LIKE 'referral-passive:%') AS earned_passive,
           (SELECT coalesce(sum(amount), 0) FROM shell_adjustments WHERE kind = 'referral_reward' AND amount > 0 AND ref NOT LIKE 'referral-passive:%') AS earned_active`,
        [ACTIVE_REFERRAL_HOURS],
      ),
      db.query(
        `WITH bounds AS (SELECT greatest(coalesce(min(at AT TIME ZONE 'UTC')::date, (now() AT TIME ZONE 'UTC')::date - 29), (now() AT TIME ZONE 'UTC')::date - 179) AS first FROM referrals),
           days AS (SELECT to_char(d, 'YYYY-MM-DD') AS day FROM bounds, generate_series(least(bounds.first, (now() AT TIME ZONE 'UTC')::date - 13), (now() AT TIME ZONE 'UTC')::date, interval '1 day') AS d),
           r AS (SELECT ${utcDay("at")} AS day FROM referrals WHERE at >= now() - interval '181 days')
         SELECT days.day, count(r.day)::int AS referred FROM days LEFT JOIN r ON r.day = days.day GROUP BY days.day ORDER BY days.day`,
      ),
    ]);
    const needle = q.toLowerCase();
    const matching = all.filter((r) => (!flagged || r.flags.length) && (!needle || r.slackId.toLowerCase().includes(needle) || (r.name ?? "").toLowerCase().includes(needle) || (r.code ?? "") === needle));
    const t = totals.rows[0];
    return {
      leaders: matching.slice(offset, offset + PAGE_SIZE).map((r, i) => ({ ...r, rank: all.indexOf(r) + 1, position: offset + i + 1 })),
      total: matching.length,
      pageSize: PAGE_SIZE,
      flaggedCount: all.filter((r) => r.flags.length).length,
      totals: {
        codes: t.codes,
        referrals: t.referrals,
        referrers: t.referrers,
        active: t.active,
        passive: t.referrals - t.active,
        earnedPassive: hours(t.earned_passive),
        earnedActive: hours(t.earned_active),
        conversion: t.referrals ? t.active / t.referrals : null,
        share: t.signups ? t.referrals / t.signups : null,
      },
      daily: daily.rows,
      activeHours: ACTIVE_REFERRAL_HOURS,
    };
  });
}

export async function referrerDetail(slackId) {
  const db = await adminStore.db();
  const [who, rows] = await Promise.all([
    db.query("SELECT s.name, s.at, c.code FROM referral_codes c FULL JOIN rsvps s ON s.slack_id = c.slack_id WHERE coalesce(c.slack_id, s.slack_id) = $1", [slackId]),
    db.query(
      `SELECT r.referred_slack_id, r.at, s.name, s.at AS joined_at, coalesce(p.projects, 0) AS projects, coalesce(p.approved, 0) AS approved, coalesce(p.furthest, 0) AS furthest
       FROM referrals r LEFT JOIN rsvps s ON s.slack_id = r.referred_slack_id LEFT JOIN (${projectTotals()}) p ON p.slack_id = r.referred_slack_id
       WHERE r.referrer_slack_id = $1 ORDER BY coalesce(p.approved, 0) >= $2 DESC, r.at DESC LIMIT 500`,
      [slackId, ACTIVE_REFERRAL_HOURS],
    ),
  ]);
  if (!who.rows[0] && !rows.rows.length) throw new StoreError(404, "no referrals for that user");
  return {
    referrer: { slackId, name: who.rows[0]?.name ?? null, code: who.rows[0]?.code ?? null },
    referred: rows.rows.map((r) => ({
      slackId: r.referred_slack_id,
      name: r.name ?? null,
      referredAt: iso(r.at),
      joinedAt: iso(r.joined_at),
      projects: r.projects,
      approvedHours: hours(r.approved),
      furthest: own(FURTHEST_LABELS, r.furthest, "none"),
      active: hours(r.approved) >= ACTIVE_REFERRAL_HOURS,
    })),
    activeHours: ACTIVE_REFERRAL_HOURS,
  };
}

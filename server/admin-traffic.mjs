import { ACTIVE_REFERRAL_HOURS } from "./app-store.mjs";
import { adminStore } from "./admin-store.mjs";
import { getRates, rateAt } from "./rates.mjs";
import { refreshTraffic } from "./traffic.mjs";
import { REGIONS, regionForCountry } from "../src/lib/regions.mjs";

export const TRAFFIC_RANGES = { "24h": 1, "7d": 7, "30d": 30, all: null, custom: null };
export const TRAFFIC_TABLES = [
  "visitors_daily",
  "pages",
  "referrers",
  "utm",
  "devices",
  "countries",
  "funnel",
  "events",
  "commands",
  "guides",
  "shop_prizes",
  "shop_regions",
  "shop_rates",
  "referrals",
  "review_stages",
  "reviewers",
  "queue_daily",
  "shells_daily",
];

const DAY_MS = 86_400_000;
const MAX_DAYS = 730;
const CACHE_MS = 30_000;
const TOP = 25;
const ORDER_VALUE = `coalesce(value_cents, round(hours * 100))`;
const DAYS = "WITH days AS (SELECT to_char(d, 'YYYY-MM-DD') AS day FROM generate_series($1::date, $2::date, interval '1 day') AS d)";
const FROM_START = "($1::date::timestamp AT TIME ZONE 'UTC')";
const TO_END = "(($2::date + 1)::timestamp AT TIME ZONE 'UTC')";
const utcDay = (column) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`;
const hours = (value) => Math.round(Number(value ?? 0) * 100) / 100;
const dayString = (ms) => new Date(ms).toISOString().slice(0, 10);
export const dayAfter = (day) => new Date(Date.parse(`${day}T00:00:00Z`) + DAY_MS).toISOString();
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const cache = new Map();
const MAX_CACHE = 200;

export function cached(key, load) {
  if (cache.size > MAX_CACHE) cache.clear();
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.promise;
  const promise = load();
  cache.set(key, { at: Date.now(), promise });
  promise.catch(() => cache.delete(key));
  return promise;
}

export async function trafficPeriod(db, { range = "7d", from = "", to = "" } = {}) {
  const today = dayString(Date.now());
  const todayMs = Date.parse(`${today}T00:00:00Z`);
  const earliest = dayString(todayMs - (MAX_DAYS - 1) * DAY_MS);
  let start;
  let end = today;
  if (range === "custom" && DATE.test(from) && DATE.test(to) && !Number.isNaN(Date.parse(`${from}T00:00:00Z`)) && !Number.isNaN(Date.parse(`${to}T00:00:00Z`))) {
    start = from <= to ? from : to;
    end = from <= to ? to : from;
    if (end > today) end = today;
    if (start > end) start = end;
  } else if (range === "all") {
    const { rows } = await db.query(
      `SELECT least(
         (SELECT to_char(min(at) AT TIME ZONE 'UTC', 'YYYY-MM-DD') FROM rsvps),
         (SELECT to_char(min(day), 'YYYY-MM-DD') FROM traffic_daily)
       ) AS first`,
    );
    start = rows[0].first ?? dayString(todayMs - 29 * DAY_MS);
  } else {
    const days = TRAFFIC_RANGES[range] ?? 7;
    start = dayString(todayMs - (days - 1) * DAY_MS);
  }
  if (start < earliest) start = earliest;
  if (end < start) end = start;
  const length = Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / DAY_MS) + 1;
  const prevEnd = dayString(Date.parse(`${start}T00:00:00Z`) - DAY_MS);
  const prevStart = dayString(Date.parse(`${start}T00:00:00Z`) - length * DAY_MS);
  return { range: range in TRAFFIC_RANGES ? range : "7d", start, end, days: length, prev: { start: prevStart, end: prevEnd } };
}

export function groupMetrics(rows) {
  const by = new Map();
  for (const row of rows) {
    if (!by.has(row.metric)) by.set(row.metric, []);
    by.get(row.metric).push({ key: row.key, views: row.views, visitors: row.visitors });
  }
  const list = (metric, sort = "views") => (by.get(metric) ?? []).sort((a, b) => b[sort] - a[sort] || b.views - a.views || a.key.localeCompare(b.key));
  return { list, total: list("total")[0] ?? { views: 0, visitors: 0 }, events: Object.fromEntries(list("event").map((r) => [r.key, r])) };
}

export async function breakdown(db, start, end) {
  const { rows } = await db.query(
    `SELECT metric, key, sum(views)::int AS views, sum(visitors)::int AS visitors FROM traffic_daily
     WHERE day >= $1::date AND day <= $2::date GROUP BY metric, key`,
    [start, end],
  );
  return groupMetrics(rows);
}

export const PROGRESS_JOINS = `
  LEFT JOIN (SELECT slack_id, bool_or(status <> 'building' OR submitted_at IS NOT NULL) AS shipped, bool_or(status = 'approved') AS approved, bool_or(status = 'approved' OR is_update) AS approved_once FROM projects GROUP BY slack_id) p ON p.slack_id = c.slack_id
  LEFT JOIN hackatime_tokens t ON t.slack_id = c.slack_id
  LEFT JOIN (SELECT DISTINCT p.slack_id FROM project_reviews r JOIN projects p ON p.id = r.project_id WHERE r.stage = 't1' AND r.decision = 'approved') t1 ON t1.slack_id = c.slack_id
  LEFT JOIN (SELECT DISTINCT slack_id FROM orders WHERE status IN ('pending', 'fulfilled')) o ON o.slack_id = c.slack_id`;

export const PROGRESS_COUNTS = `count(*)::int AS signed_up,
  (count(*) FILTER (WHERE t.slack_id IS NOT NULL))::int AS hackatime,
  (count(*) FILTER (WHERE p.slack_id IS NOT NULL))::int AS created,
  (count(*) FILTER (WHERE p.shipped))::int AS shipped,
  (count(*) FILTER (WHERE t1.slack_id IS NOT NULL OR p.approved))::int AS passed_t1,
  (count(*) FILTER (WHERE p.approved))::int AS approved,
  (count(*) FILTER (WHERE p.approved_once))::int AS approved_once,
  (count(*) FILTER (WHERE o.slack_id IS NOT NULL))::int AS ordered`;

export async function signupProgress(db, from, to = "infinity") {
  const { rows } = await db.query(`SELECT ${PROGRESS_COUNTS} FROM rsvps c ${PROGRESS_JOINS} WHERE c.at >= $1::timestamptz AND c.at < $2::timestamptz`, [from, to]);
  return rows[0];
}

export const PROGRESS_STEPS = [
  { key: "signed_up", label: "Signed up" },
  { key: "hackatime", label: "Connected Hackatime" },
  { key: "created", label: "Created a project" },
  { key: "shipped", label: "Shipped" },
  { key: "passed_t1", label: "Passed T1" },
  { key: "approved", label: "Approved at T2" },
];

function buildFunnel(landing, started, f) {
  const steps = [
    { key: "landing", label: "Landing page visitors", counts: "visitors per day", n: landing },
    { key: "login_started", label: "Login started", counts: "visitors per day", n: started },
    { key: "signed_up", label: "Logged in, new accounts", n: f.signed_up },
    { key: "hackatime", label: "Connected Hackatime", n: f.hackatime },
    { key: "created", label: "Created a project", n: f.created },
    { key: "shipped", label: "Shipped", n: f.shipped },
    { key: "passed_t1", label: "Passed T1", n: f.passed_t1 },
    { key: "approved", label: "Approved at T2", n: f.approved },
    { key: "ordered", label: "Placed a first order", n: f.ordered },
  ];
  const first = steps[0].n;
  return steps.map((step, i) => {
    const prev = i ? steps[i - 1].n : null;
    return {
      ...step,
      counts: step.counts ?? "accounts",
      ofFirst: first ? step.n / first : null,
      ofPrevious: prev ? step.n / prev : null,
      dropped: prev === null ? 0 : Math.max(0, prev - step.n),
    };
  });
}

async function shellsOverview(db) {
  const [totals, pending, rates] = await Promise.all([
    db.query(
      `SELECT
         (SELECT coalesce(sum(approved_hours), 0) FROM projects WHERE status = 'approved' OR is_update) AS approved,
         (SELECT coalesce(sum(approved_shells), 0) FROM projects WHERE status = 'approved' OR is_update) AS approved_shells,
         (SELECT coalesce(sum(amount) FILTER (WHERE amount > 0), 0) FROM shell_adjustments) AS bonus,
         (SELECT coalesce(sum(-amount) FILTER (WHERE amount < 0), 0) FROM shell_adjustments) AS clawed,
         (SELECT coalesce(sum(hours), 0) FROM orders WHERE status IN ('pending', 'fulfilled')) AS spent,
         (SELECT coalesce(sum(hours), 0) FROM orders WHERE status = 'pending') AS reserved`,
    ),
    db.query(`SELECT coalesce(sum(${ORDER_VALUE}), 0)::int AS cents, count(*)::int AS n FROM orders WHERE status = 'pending'`),
    getRates(),
  ]);
  const t = totals.rows[0];
  const issued = hours(Number(t.approved_shells) + Number(t.bonus));
  const spent = hours(t.spent);
  const clawed = hours(t.clawed);
  const outstanding = Math.max(0, hours(issued - clawed - spent));
  return {
    issued,
    approvedHours: hours(t.approved),
    bonus: hours(t.bonus),
    clawedBack: clawed,
    spent,
    outstanding,
    reserved: hours(t.reserved),
    rate: rateAt(rates),
    baseRate: rates.baseRate,
    liabilityCents: Math.round(outstanding * 100),
    spentCents: Math.round(spent * 100),
    pendingOrderCents: pending.rows[0].cents,
    pendingOrders: pending.rows[0].n,
  };
}

export function liability() {
  return cached("liability", async () => shellsOverview(await adminStore.db()));
}

function regionSplit(rows) {
  const by = new Map(REGIONS.map((r) => [r.code, { region: r.code, label: r.label, views: 0, visitors: 0 }]));
  by.set("unknown", { region: "unknown", label: "Unknown", views: 0, visitors: 0 });
  for (const row of rows) {
    const bucket = by.get(regionForCountry(row.key) ?? "unknown");
    bucket.views += row.views;
    bucket.visitors += row.visitors;
  }
  return [...by.values()].filter((r) => r.views || r.visitors);
}

async function compute(query) {
  const db = await adminStore.db();
  await refreshTraffic({ maxAgeMs: 60_000, recentDays: 2 }).catch((err) => console.error("traffic refresh failed:", err?.message ?? err));
  const period = await trafficPeriod(db, query);
  const { start, end, prev } = period;
  const args = [start, end];
  const [now, before, series, funnel, funnelBefore, prizes, regions, orderMakers, rateRows, referrals, queue, stages, reviewers, shellDays, totals, shellSummary, rates] = await Promise.all([
    breakdown(db, start, end),
    breakdown(db, prev.start, prev.end),
    db.query(
      `${DAYS}, t AS (SELECT to_char(day, 'YYYY-MM-DD') AS day, views, visitors FROM traffic_daily WHERE metric = 'total' AND day >= $1::date AND day <= $2::date)
       SELECT days.day, coalesce(t.views, 0)::int AS views, coalesce(t.visitors, 0)::int AS visitors FROM days LEFT JOIN t ON t.day = days.day ORDER BY days.day`,
      args,
    ),
    signupProgress(db, `${start}T00:00:00Z`, dayAfter(end)),
    signupProgress(db, `${prev.start}T00:00:00Z`, dayAfter(prev.end)),
    db.query(
      `SELECT prize, prize_name, count(*)::int AS orders, sum(quantity)::int AS quantity, sum(hours) AS shells, sum(${ORDER_VALUE})::int AS cents
       FROM orders WHERE status IN ('pending', 'fulfilled') AND created_at >= ${FROM_START} AND created_at < ${TO_END}
       GROUP BY prize, prize_name ORDER BY cents DESC, orders DESC LIMIT ${TOP}`,
      args,
    ),
    db.query(
      `SELECT coalesce(region, 'unknown') AS region, count(*)::int AS orders, count(DISTINCT slack_id)::int AS makers, sum(hours) AS shells, sum(${ORDER_VALUE})::int AS cents
       FROM orders WHERE status IN ('pending', 'fulfilled') AND created_at >= ${FROM_START} AND created_at < ${TO_END} GROUP BY 1 ORDER BY cents DESC`,
      args,
    ),
    db.query(`SELECT count(DISTINCT slack_id)::int AS n FROM orders WHERE status IN ('pending', 'fulfilled') AND created_at >= ${FROM_START} AND created_at < ${TO_END}`, args),
    db.query(
      `SELECT shell_rate AS rate, count(*)::int AS projects, sum(approved_shells) AS shells
       FROM projects WHERE status = 'approved' AND shell_rate IS NOT NULL AND reviewed_at >= ${FROM_START} AND reviewed_at < ${TO_END} GROUP BY 1 ORDER BY 1`,
      args,
    ),
    db.query(
      `SELECT
         (SELECT count(*) FROM referrals WHERE at >= ${FROM_START} AND at < ${TO_END})::int AS signups,
         (SELECT count(DISTINCT referrer_slack_id) FROM referrals WHERE at >= ${FROM_START} AND at < ${TO_END})::int AS referrers,
         (SELECT count(*) FROM referrals r WHERE r.at >= ${FROM_START} AND r.at < ${TO_END}
            AND (SELECT coalesce(sum(p.approved_hours), 0) FROM projects p WHERE p.slack_id = r.referred_slack_id AND (p.status = 'approved' OR p.is_update)) >= ${ACTIVE_REFERRAL_HOURS})::int AS active`,
      args,
    ),
    db.query(
      `${DAYS}, items AS (
         SELECT stage, queued_since AS since, created_at AS until FROM project_reviews WHERE decision <> 'reverted' AND queued_since IS NOT NULL
         UNION ALL SELECT coalesce(review_stage, 't1'), coalesce(submitted_at, updated_at), NULL FROM projects WHERE status = 'submitted')
       SELECT days.day,
         (SELECT count(*) FROM items i WHERE i.stage = 't1' AND i.since < ((days.day::date + 1)::timestamp AT TIME ZONE 'UTC') AND (i.until IS NULL OR i.until >= ((days.day::date + 1)::timestamp AT TIME ZONE 'UTC')))::int AS t1,
         (SELECT count(*) FROM items i WHERE i.stage = 't2' AND i.since < ((days.day::date + 1)::timestamp AT TIME ZONE 'UTC') AND (i.until IS NULL OR i.until >= ((days.day::date + 1)::timestamp AT TIME ZONE 'UTC')))::int AS t2
       FROM days ORDER BY days.day`,
      args,
    ),
    db.query(
      `SELECT stage, count(*)::int AS n,
         percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM created_at - queued_since)) AS median,
         percentile_cont(0.9) WITHIN GROUP (ORDER BY extract(epoch FROM created_at - queued_since)) AS p90
       FROM project_reviews WHERE decision <> 'reverted' AND queued_since IS NOT NULL AND created_at >= ${FROM_START} AND created_at < ${TO_END} GROUP BY stage ORDER BY stage`,
      args,
    ),
    db.query(
      `SELECT r.reviewer_slack_id AS id, coalesce(s.name, r.reviewer_slack_id) AS name, count(*)::int AS decisions,
         (count(*) FILTER (WHERE r.decision = 'approved'))::int AS approved,
         (count(*) FILTER (WHERE r.decision IN ('changes', 'rejected')))::int AS sent_back,
         (count(*) FILTER (WHERE r.stage = 't1'))::int AS t1, (count(*) FILTER (WHERE r.stage = 't2'))::int AS t2
       FROM project_reviews r LEFT JOIN rsvps s ON s.slack_id = r.reviewer_slack_id
       WHERE r.decision <> 'reverted' AND r.created_at >= ${FROM_START} AND r.created_at < ${TO_END} GROUP BY 1, 2 ORDER BY decisions DESC LIMIT ${TOP}`,
      args,
    ),
    db.query(
      `${DAYS}, e AS (SELECT ${utcDay("reviewed_at")} AS day, approved_shells FROM projects WHERE status = 'approved' AND reviewed_at >= ${FROM_START} AND reviewed_at < ${TO_END}),
         a AS (SELECT ${utcDay("created_at")} AS day, amount FROM shell_adjustments WHERE amount > 0 AND created_at >= ${FROM_START} AND created_at < ${TO_END}),
         o AS (SELECT ${utcDay("created_at")} AS day, hours, ${ORDER_VALUE} AS cents FROM orders WHERE status IN ('pending', 'fulfilled') AND created_at >= ${FROM_START} AND created_at < ${TO_END})
       SELECT days.day,
         (SELECT coalesce(sum(approved_shells), 0) FROM e WHERE e.day = days.day) + (SELECT coalesce(sum(amount), 0) FROM a WHERE a.day = days.day) AS issued,
         (SELECT coalesce(sum(hours), 0) FROM o WHERE o.day = days.day) AS spent,
         (SELECT coalesce(sum(cents), 0) FROM o WHERE o.day = days.day)::int AS cents,
         (SELECT count(*) FROM o WHERE o.day = days.day)::int AS orders
       FROM days ORDER BY days.day`,
      args,
    ),
    db.query(
      `SELECT
         (SELECT count(*) FROM rsvps WHERE at >= ${FROM_START} AND at < ${TO_END})::int AS signups,
         (SELECT count(*) FROM rsvps WHERE at >= ($3::date::timestamp AT TIME ZONE 'UTC') AND at < (($4::date + 1)::timestamp AT TIME ZONE 'UTC'))::int AS signups_prev,
         (SELECT count(*) FROM orders WHERE status IN ('pending', 'fulfilled') AND created_at >= ${FROM_START} AND created_at < ${TO_END})::int AS orders,
         (SELECT count(*) FROM orders WHERE status IN ('pending', 'fulfilled') AND created_at >= ($3::date::timestamp AT TIME ZONE 'UTC') AND created_at < (($4::date + 1)::timestamp AT TIME ZONE 'UTC'))::int AS orders_prev,
         (SELECT coalesce(sum(${ORDER_VALUE}), 0) FROM orders WHERE status IN ('pending', 'fulfilled') AND created_at >= ${FROM_START} AND created_at < ${TO_END})::int AS cents,
         (SELECT coalesce(sum(${ORDER_VALUE}), 0) FROM orders WHERE status IN ('pending', 'fulfilled') AND created_at >= ($3::date::timestamp AT TIME ZONE 'UTC') AND created_at < (($4::date + 1)::timestamp AT TIME ZONE 'UTC'))::int AS cents_prev`,
      [start, end, prev.start, prev.end],
    ),
    shellsOverview(db),
    getRates(),
  ]);

  const landing = (b) => (b.list("page").find((r) => r.key === "/") ?? { visitors: 0 }).visitors;
  const started = (b) => b.events.login_started?.visitors ?? 0;
  const count = (b, key) => b.events[key]?.views ?? 0;
  const t = totals.rows[0];
  const metricsFor = (b, side) => ({
    visits: b.total.visitors,
    views: b.total.views,
    signups: side === "now" ? t.signups : t.signups_prev,
    orders: side === "now" ? t.orders : t.orders_prev,
    cents: side === "now" ? t.cents : t.cents_prev,
    loginsStarted: count(b, "login_started"),
    linksCopied: count(b, "referral_link_copied"),
  });
  const rateKind = (rate) => (Number(rate) === rates.baseRate ? "base" : "other");
  const eventNames = Object.keys(now.events).sort((a, b) => now.events[b].views - now.events[a].views);
  const reviewerRows = reviewers.rows;

  return {
    period,
    generatedAt: new Date().toISOString(),
    totals: { current: metricsFor(now, "now"), previous: metricsFor(before, "prev") },
    days: series.rows,
    authShare: { in: now.list("auth").find((r) => r.key === "in")?.views ?? 0, out: now.list("auth").find((r) => r.key === "out")?.views ?? 0 },
    refPresent: now.list("ref")[0]?.views ?? 0,
    pages: now.list("page").slice(0, TOP),
    referrers: now.list("referrer").slice(0, TOP),
    utm: now.list("utm").slice(0, TOP).map((r) => {
      const [source, medium, campaign] = r.key.split("|");
      return { source: source || "", medium: medium || "", campaign: campaign || "", views: r.views, visitors: r.visitors };
    }),
    devices: now.list("device"),
    countries: now.list("country").slice(0, TOP),
    visitorRegions: regionSplit(now.list("country")),
    funnel: buildFunnel(landing(now), started(now), funnel),
    funnelPrevious: buildFunnel(landing(before), started(before), funnelBefore),
    events: eventNames.map((name) => ({ name, views: now.events[name].views, visitors: now.events[name].visitors, previous: before.events[name]?.views ?? 0 })),
    commands: now.list("command").slice(0, TOP),
    guides: now.list("guide").slice(0, TOP),
    galleryViews: count(now, "gallery_viewed"),
    galleryPrevious: count(before, "gallery_viewed"),
    guideViews: count(now, "guide_viewed"),
    guidePrevious: count(before, "guide_viewed"),
    shop: {
      prizes: prizes.rows.map((r) => ({ prize: r.prize, name: r.prize_name, orders: r.orders, quantity: r.quantity, shells: hours(r.shells), cents: r.cents })),
      regions: regions.rows.map((r) => ({ region: r.region, label: REGIONS.find((x) => x.code === r.region)?.label ?? "Unknown", orders: r.orders, makers: r.makers, shells: hours(r.shells), cents: r.cents })),
      makersOrdering: orderMakers.rows[0].n,
      regionChanges: now.list("region").map((r) => ({ region: r.key, label: REGIONS.find((x) => x.code === r.key)?.label ?? r.key, views: r.views, visitors: r.visitors })),
      limitHits: count(now, "order_limit_hit"),
      limitHitsPrevious: count(before, "order_limit_hit"),
      rates: rateRows.rows.map((r) => ({ rate: Number(r.rate), kind: rateKind(r.rate), projects: r.projects, shells: hours(r.shells) })),
    },
    referrals: {
      linksCopied: count(now, "referral_link_copied"),
      linksCopiedPrevious: count(before, "referral_link_copied"),
      signups: referrals.rows[0].signups,
      referrers: referrals.rows[0].referrers,
      active: referrals.rows[0].active,
    },
    review: {
      queue: queue.rows,
      stages: stages.rows.map((r) => ({ stage: r.stage, decisions: r.n, medianSeconds: Math.round(Number(r.median)), p90Seconds: Math.round(Number(r.p90)) })),
      reviewers: reviewerRows.map((r) => ({ id: r.id, name: r.name, decisions: r.decisions, approved: r.approved, sentBack: r.sent_back, t1: r.t1, t2: r.t2 })),
    },
    shells: {
      ...shellSummary,
      days: shellDays.rows.map((r) => ({ day: r.day, issued: hours(r.issued), spent: hours(r.spent), cents: r.cents, orders: r.orders })),
    },
  };
}

export function trafficReport(query) {
  const key = `traffic:${query.range ?? ""}:${query.from ?? ""}:${query.to ?? ""}`;
  return cached(key, () => compute(query));
}

export const csvCell = (value) => {
  let text = value === null || value === undefined ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

export const toCsv = ({ header, rows }) => `${[header.join(","), ...rows.map((row) => row.map(csvCell).join(","))].join("\r\n")}\r\n`;

const pct = (value) => (value === null ? "" : Math.round(value * 1000) / 10);

export function trafficTable(report, table) {
  const views = (rows, label = "key") => ({ header: [label, "views", "visitors"], rows: rows.map((r) => [r.key, r.views, r.visitors]) });
  switch (table) {
    case "visitors_daily":
      return { header: ["day", "views", "visitors"], rows: report.days.map((r) => [r.day, r.views, r.visitors]) };
    case "pages":
      return views(report.pages, "path");
    case "referrers":
      return views(report.referrers, "referrer_host");
    case "utm":
      return { header: ["source", "medium", "campaign", "views", "visitors"], rows: report.utm.map((r) => [r.source, r.medium, r.campaign, r.views, r.visitors]) };
    case "devices":
      return views(report.devices, "device");
    case "countries":
      return views(report.countries, "country");
    case "funnel":
      return { header: ["step", "count", "percent_of_first", "percent_of_previous", "dropped_from_previous"], rows: report.funnel.map((r) => [r.label, r.n, pct(r.ofFirst), pct(r.ofPrevious), r.dropped]) };
    case "events":
      return { header: ["event", "count", "visitors", "previous_period"], rows: report.events.map((r) => [r.name, r.views, r.visitors, r.previous]) };
    case "commands":
      return views(report.commands, "command");
    case "guides":
      return views(report.guides, "guide");
    case "shop_prizes":
      return { header: ["prize", "orders", "units", "shells", "dollars"], rows: report.shop.prizes.map((r) => [r.name, r.orders, r.quantity, r.shells, r.cents / 100]) };
    case "shop_regions":
      return { header: ["region", "orders", "makers", "shells", "dollars"], rows: report.shop.regions.map((r) => [r.label, r.orders, r.makers, r.shells, r.cents / 100]) };
    case "shop_rates":
      return { header: ["shells_per_hour", "kind", "projects", "shells"], rows: report.shop.rates.map((r) => [r.rate, r.kind, r.projects, r.shells]) };
    case "referrals":
      return {
        header: ["links_copied", "signups", "referrers", "active"],
        rows: [[report.referrals.linksCopied, report.referrals.signups, report.referrals.referrers, report.referrals.active]],
      };
    case "review_stages":
      return { header: ["stage", "decisions", "median_seconds", "p90_seconds"], rows: report.review.stages.map((r) => [r.stage, r.decisions, r.medianSeconds, r.p90Seconds]) };
    case "reviewers":
      return { header: ["reviewer", "decisions", "approved", "sent_back", "t1", "t2"], rows: report.review.reviewers.map((r, i) => [`reviewer ${i + 1}`, r.decisions, r.approved, r.sentBack, r.t1, r.t2]) };
    case "queue_daily":
      return { header: ["day", "t1_queue", "t2_queue"], rows: report.review.queue.map((r) => [r.day, r.t1, r.t2]) };
    case "shells_daily":
      return { header: ["day", "shells_issued", "shells_spent", "order_dollars", "orders"], rows: report.shells.days.map((r) => [r.day, r.issued, r.spent, r.cents / 100, r.orders]) };
    default:
      return null;
  }
}

export function trafficCsv(report, table) {
  const found = trafficTable(report, table);
  if (!found) return null;
  return toCsv(found);
}

import { ACTIVE_REFERRAL_HOURS, StoreError } from "./app-store.mjs";
import { adminStore } from "./admin-store.mjs";
import { nudgeStats } from "./hackatime-nudge.mjs";
import { PROGRESS_COUNTS, PROGRESS_JOINS, breakdown, cached, dayAfter, groupMetrics, liability, signupProgress, toCsv, trafficPeriod } from "./admin-traffic.mjs";
import { dailySource, signupSource, sourceName } from "./source-names.mjs";
import { refreshTraffic, returnHosts, windowMetrics } from "./traffic.mjs";
import { REGIONS } from "../src/lib/regions.mjs";

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const MAX_ROWS = 500;
const ORDER_CENTS = `coalesce(value_cents, round(hours * 100))`;
const PLACED = "status IN ('pending', 'fulfilled')";
const IN_WINDOW = (column) => `${column} >= $1::timestamptz AND ${column} < $2::timestamptz`;
const EMPTY = { views: 0, visitors: 0 };

const round = (value) => Math.round(Number(value ?? 0) * 100) / 100;

async function statsPeriod(db, query) {
  if (query.range === "24h") {
    const now = Math.ceil(Date.now() / MINUTE_MS) * MINUTE_MS;
    const start = Math.floor(now / HOUR_MS) * HOUR_MS - 23 * HOUR_MS;
    return {
      range: "24h",
      hourly: true,
      from: new Date(start).toISOString(),
      to: new Date(now).toISOString(),
      prev: { from: new Date(start - DAY_MS).toISOString(), to: new Date(now - DAY_MS).toISOString() },
    };
  }
  const { range, start, end, prev } = await trafficPeriod(db, query);
  return {
    range,
    hourly: false,
    start,
    end,
    from: `${start}T00:00:00.000Z`,
    to: dayAfter(end),
    prev: range === "all" ? null : { start: prev.start, end: prev.end, from: `${prev.start}T00:00:00.000Z`, to: `${start}T00:00:00.000Z` },
  };
}

async function measuredSince(db) {
  const { rows } = await db.query(
    `SELECT to_char(min(day) FILTER (WHERE metric = 'total'), 'YYYY-MM-DD') AS traffic,
       to_char(min(day) FILTER (WHERE metric = 'source'), 'YYYY-MM-DD') AS sources,
       to_char(min(day) FILTER (WHERE metric = 'event' AND key = 'referral_visit'), 'YYYY-MM-DD') AS referral_visits,
       (SELECT to_char(min(at) AT TIME ZONE 'UTC', 'YYYY-MM-DD') FROM rsvps) AS signups,
       (SELECT to_char(min(at) AT TIME ZONE 'UTC', 'YYYY-MM-DD') FROM rsvps WHERE signup_with_ref IS NOT NULL) AS signup_sources
     FROM traffic_daily WHERE metric IN ('total', 'source') OR (metric = 'event' AND key = 'referral_visit')`,
  );
  const r = rows[0];
  return { traffic: r.traffic, sources: r.sources, referralVisits: r.referral_visits, signups: r.signups, signupSources: r.signup_sources };
}

const metricsIn = (db, part) =>
  cached(`metrics:${part.from}:${part.to}`, async () => (part.start ? breakdown(db, part.start, part.end) : groupMetrics(await windowMetrics(part.from, part.to))));

const comparable = (period, since) => Boolean(period.prev && since && period.prev.from.slice(0, 10) >= since);

async function context(query) {
  const db = await adminStore.db();
  await refreshTraffic({ maxAgeMs: 60_000, recentDays: 2 }).catch((err) => console.error("traffic refresh failed:", err?.message ?? err));
  const [period, since] = await Promise.all([statsPeriod(db, query), cached("since", () => measuredSince(db))]);
  return { db, period, since };
}

const shownPeriod = ({ range, hourly, from, to, prev }) => ({ range, hourly, from, to, prev: prev && { from: prev.from, to: prev.to } });

function buckets(period) {
  const step = period.hourly ? HOUR_MS : DAY_MS;
  const out = [];
  for (let t = Date.parse(period.from); t < Date.parse(period.to); t += step) out.push(new Date(t).toISOString());
  return out;
}

async function perBucket(db, period, sql) {
  const { rows } = await db.query(sql(period.hourly ? "hour" : "day"), [period.from, period.to]);
  return new Map(rows.map((r) => [r.at.toISOString(), r]));
}

const bucketOf = (unit, column) => `date_trunc('${unit}', ${column} AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`;

function visitorBuckets(db, period) {
  if (period.hourly) {
    return perBucket(
      db,
      period,
      (unit) => `SELECT ${bucketOf(unit, "at")} AS at, count(*)::int AS views, count(DISTINCT visitor)::int AS visitors FROM traffic_events WHERE kind = 'view' AND ${IN_WINDOW("at")} GROUP BY 1`,
    );
  }
  return perBucket(db, period, () => `SELECT day::timestamp AT TIME ZONE 'UTC' AS at, views, visitors FROM traffic_daily WHERE metric = 'total' AND day >= ($1::timestamptz AT TIME ZONE 'UTC')::date AND day < ($2::timestamptz AT TIME ZONE 'UTC')::date`);
}

async function countsIn(db, { from, to }) {
  const { rows } = await db.query(
    `SELECT
       (SELECT count(*) FROM rsvps WHERE ${IN_WINDOW("at")})::int AS signups,
       (SELECT count(*) FROM referrals WHERE ${IN_WINDOW("at")})::int AS referred,
       (SELECT count(*) FROM projects WHERE ${IN_WINDOW("submitted_at")})::int AS shipped,
       (SELECT count(DISTINCT r.project_id) FROM project_reviews r WHERE r.stage = 't2' AND r.decision = 'approved' AND ${IN_WINDOW("r.created_at")}
          AND NOT EXISTS (SELECT 1 FROM project_reviews later WHERE later.project_id = r.project_id AND later.cycle = r.cycle AND later.decision = 'reverted' AND later.id > r.id))::int AS approved,
       (SELECT count(*) FROM orders WHERE ${PLACED} AND ${IN_WINDOW("created_at")})::int AS orders`,
    [from, to],
  );
  return rows[0];
}

async function overview(query) {
  const { db, period, since } = await context(query);
  const [now, counts, before, countsBefore, visits, signups] = await Promise.all([
    metricsIn(db, period),
    countsIn(db, period),
    period.prev && metricsIn(db, period.prev),
    period.prev && countsIn(db, period.prev),
    visitorBuckets(db, period),
    perBucket(
      db,
      period,
      (unit) => `SELECT ${bucketOf(unit, "s.at")} AS at, count(*)::int AS signups, (count(r.referred_slack_id))::int AS referred
        FROM rsvps s LEFT JOIN referrals r ON r.referred_slack_id = s.slack_id WHERE ${IN_WINDOW("s.at")} GROUP BY 1`,
    ),
  ]);
  const measured = { traffic: comparable(period, since.traffic), program: comparable(period, since.signups) };
  const number = (key, value, previous, kind) => ({ key, value, previous: measured[kind] ? previous : null });
  return {
    period: shownPeriod(period),
    since,
    numbers: [
      number("visitors", now.total.visitors, before?.total.visitors, "traffic"),
      number("signups", counts.signups, countsBefore?.signups, "program"),
      number("referred", counts.referred, countsBefore?.referred, "program"),
      number("shipped", counts.shipped, countsBefore?.shipped, "program"),
      number("approved", counts.approved, countsBefore?.approved, "program"),
      number("orders", counts.orders, countsBefore?.orders, "program"),
    ],
    days: buckets(period).map((at) => ({
      at,
      visitors: !period.hourly && (!since.traffic || at.slice(0, 10) < since.traffic) ? null : (visits.get(at)?.visitors ?? 0),
      views: visits.get(at)?.views ?? 0,
      signups: signups.get(at)?.signups ?? 0,
      referred: signups.get(at)?.referred ?? 0,
    })),
  };
}

const PROGRESS = ["signups", "referred", "hackatime", "created", "shipped", "approved"];
const blankProgress = () => Object.fromEntries(PROGRESS.map((key) => [key, 0]));
const addProgress = (target, row) => {
  for (const key of PROGRESS) target[key] += row[key];
};

async function signupsBySource(db, period) {
  const { rows } = await db.query(
    `SELECT c.signup_utm_source, c.signup_utm_medium, c.signup_utm_campaign, c.signup_referrer, c.signup_with_ref, count(f.referred_slack_id)::int AS referred, ${PROGRESS_COUNTS}
     FROM rsvps c ${PROGRESS_JOINS} LEFT JOIN referrals f ON f.referred_slack_id = c.slack_id WHERE ${IN_WINDOW("c.at")} GROUP BY 1, 2, 3, 4, 5`,
    [period.from, period.to],
  );
  return rows.map((r) => ({ ...r, signups: r.signed_up, approved: r.approved_once }));
}

const utmKey = (source, medium, campaign) => [source ?? "", medium ?? "", campaign ?? ""].join("|");
const bySize = (a, b) => b.visitors - a.visitors || b.signups - a.signups || String(a.label ?? a.host ?? a.source).localeCompare(String(b.label ?? b.host ?? b.source));

function groupSources(daily, signups) {
  const groups = new Map();
  const groupFor = ({ key, label, raw }) => {
    if (!groups.has(key)) groups.set(key, { key, label, names: new Set(), visitors: 0, ...blankProgress() });
    const group = groups.get(key);
    if (raw) group.names.add(raw);
    return group;
  };
  for (const row of daily) groupFor(dailySource(row.key)).visitors += row.visitors;
  for (const row of signups) addProgress(groupFor(signupSource(row)), row);
  return [...groups.values()].map((group) => ({ ...group, names: [...group.names].sort() })).sort(bySize);
}

function taggedLinks(daily, signups) {
  const links = new Map();
  const linkFor = (key) => {
    if (!links.has(key)) {
      const [source, medium, campaign] = key === "other" ? ["other", "", ""] : key.split("|");
      links.set(key, { source, medium, campaign, folded: key === "other", ...EMPTY, ...blankProgress() });
    }
    return links.get(key);
  };
  for (const row of daily) {
    const link = linkFor(row.key);
    link.views += row.views;
    link.visitors += row.visitors;
  }
  for (const row of signups) {
    if (!row.signup_utm_source && !row.signup_utm_medium && !row.signup_utm_campaign) continue;
    addProgress(linkFor(utmKey(row.signup_utm_source, row.signup_utm_medium, row.signup_utm_campaign)), row);
  }
  return [...links.values()].sort(bySize);
}

function referrerSites(daily, signups) {
  const sites = new Map();
  const siteFor = (host) => {
    if (!sites.has(host)) sites.set(host, { host, label: host === "other" ? "Small sites" : sourceName(host).label, folded: host === "other", ...EMPTY, ...blankProgress() });
    return sites.get(host);
  };
  for (const row of daily) {
    if (returnHosts().includes(row.key)) continue;
    const site = siteFor(row.key);
    site.views += row.views;
    site.visitors += row.visitors;
  }
  for (const row of signups) if (row.signup_referrer) addProgress(siteFor(row.signup_referrer), row);
  return [...sites.values()].sort((a, b) => b.visitors - a.visitors || b.signups - a.signups || a.host.localeCompare(b.host));
}

async function sources(query) {
  const { db, period, since } = await context(query);
  const [now, signups] = await Promise.all([metricsIn(db, period), signupsBySource(db, period)]);
  return {
    period: shownPeriod(period),
    since,
    groups: groupSources(now.list("source"), signups).slice(0, MAX_ROWS),
    links: taggedLinks(now.list("utm"), signups).slice(0, MAX_ROWS),
    sites: referrerSites(now.list("referrer"), signups).slice(0, MAX_ROWS),
    signups: signups.reduce((sum, row) => sum + row.signups, 0),
    unrecorded: signups.filter((row) => row.signup_with_ref === null).reduce((sum, row) => sum + row.signups, 0),
  };
}

function referralVisitBuckets(db, period) {
  if (period.hourly) {
    return perBucket(db, period, (unit) => `SELECT ${bucketOf(unit, "at")} AS at, count(*)::int AS visits FROM traffic_events WHERE name = 'referral_visit' AND ${IN_WINDOW("at")} GROUP BY 1`);
  }
  return perBucket(
    db,
    period,
    () => `SELECT day::timestamp AT TIME ZONE 'UTC' AS at, views AS visits FROM traffic_daily
      WHERE metric = 'event' AND key = 'referral_visit' AND day >= ($1::timestamptz AT TIME ZONE 'UTC')::date AND day < ($2::timestamptz AT TIME ZONE 'UTC')::date`,
  );
}

async function referralCounts(db, { from, to }) {
  const { rows } = await db.query(
    `WITH approved AS (SELECT slack_id, sum(approved_hours) AS hours FROM projects WHERE status = 'approved' OR is_update GROUP BY slack_id)
     SELECT count(*)::int AS joined, count(DISTINCT r.referrer_slack_id)::int AS referrers, (count(*) FILTER (WHERE a.hours >= $3))::int AS active,
       (SELECT count(*) FROM rsvps WHERE ${IN_WINDOW("at")})::int AS signups
     FROM referrals r LEFT JOIN approved a ON a.slack_id = r.referred_slack_id WHERE ${IN_WINDOW("r.at")}`,
    [from, to, ACTIVE_REFERRAL_HOURS],
  );
  return rows[0];
}

async function referrals(query) {
  const { db, period, since } = await context(query);
  const [now, counts, before, countsBefore, visits, joined] = await Promise.all([
    metricsIn(db, period),
    referralCounts(db, period),
    period.prev && metricsIn(db, period.prev),
    period.prev && referralCounts(db, period.prev),
    referralVisitBuckets(db, period),
    perBucket(db, period, (unit) => `SELECT ${bucketOf(unit, "at")} AS at, count(*)::int AS joined FROM referrals WHERE ${IN_WINDOW("at")} GROUP BY 1`),
  ]);
  const traffic = comparable(period, since.traffic);
  const program = comparable(period, since.signups);
  const visited = comparable(period, since.referralVisits);
  const number = (key, value, previous, known) => ({ key, value, previous: known ? previous : null });
  const event = (metrics, key) => metrics?.events[key]?.views ?? 0;
  return {
    period: shownPeriod(period),
    since,
    activeHours: ACTIVE_REFERRAL_HOURS,
    signups: counts.signups,
    referrers: counts.referrers,
    numbers: [
      number("copied", event(now, "referral_link_copied"), event(before, "referral_link_copied"), traffic),
      number("visits", since.referralVisits ? event(now, "referral_visit") : null, event(before, "referral_visit"), visited),
      number("joined", counts.joined, countsBefore?.joined, program),
      number("active", counts.active, null, false),
    ],
    days: buckets(period).map((at) => ({
      at,
      visits: !since.referralVisits || at.slice(0, 10) < since.referralVisits ? null : (visits.get(at)?.visits ?? 0),
      joined: joined.get(at)?.joined ?? 0,
    })),
  };
}

async function funnel(query) {
  const { db, period, since } = await context(query);
  const [now, progress, before] = await Promise.all([metricsIn(db, period), signupProgress(db, period.from, period.to), period.prev && signupProgress(db, period.prev.from, period.prev.to)]);
  const known = comparable(period, since.signups);
  const step = (key, column = key) => ({ key, value: progress[column], previous: known && key === "signed_up" ? before.signed_up : null });
  return {
    period: shownPeriod(period),
    since,
    visits: {
      visitors: now.total.visitors,
      landing: now.list("page").find((row) => row.key === "/")?.visitors ?? 0,
      loginStarted: now.events.login_started?.visitors ?? 0,
    },
    steps: [step("signed_up"), step("hackatime"), step("created"), step("shipped"), step("approved", "approved_once"), step("ordered")],
  };
}

async function shop(query) {
  const { db, period } = await context(query);
  const args = [period.from, period.to];
  const [shells, prizes, regions, makers, now] = await Promise.all([
    liability(),
    db.query(
      `SELECT prize, max(prize_name) AS name, count(*)::int AS orders, sum(quantity)::int AS units, sum(hours) AS shells, sum(${ORDER_CENTS})::bigint AS cents
       FROM orders WHERE ${PLACED} AND ${IN_WINDOW("created_at")} GROUP BY prize ORDER BY orders DESC, cents DESC LIMIT ${MAX_ROWS}`,
      args,
    ),
    db.query(
      `SELECT coalesce(region, 'unknown') AS region, count(*)::int AS orders, count(DISTINCT slack_id)::int AS makers, sum(hours) AS shells FROM orders
       WHERE ${PLACED} AND ${IN_WINDOW("created_at")} GROUP BY 1 ORDER BY orders DESC`,
      args,
    ),
    db.query(`SELECT count(DISTINCT slack_id)::int AS n FROM orders WHERE ${PLACED} AND ${IN_WINDOW("created_at")}`, args),
    metricsIn(db, period),
  ]);
  return {
    period: shownPeriod(period),
    shells: { issued: shells.issued, clawedBack: shells.clawedBack, spent: shells.spent, reserved: shells.reserved, outstanding: shells.outstanding, pendingOrders: shells.pendingOrders, baseRate: shells.baseRate },
    makers: makers.rows[0].n,
    limitHits: now.events.order_limit_hit?.views ?? 0,
    prizes: prizes.rows.map((r) => ({ key: r.prize, name: r.name, orders: r.orders, units: r.units, shells: round(r.shells) })),
    regions: regions.rows.map((r) => ({ key: r.region, name: REGIONS.find((x) => x.code === r.region)?.label ?? "Not recorded", orders: r.orders, makers: r.makers, shells: round(r.shells) })),
  };
}

async function visits(query) {
  const { db, period, since } = await context(query);
  const [now, before] = await Promise.all([metricsIn(db, period), period.prev && metricsIn(db, period.prev)]);
  const known = comparable(period, since.traffic);
  const top = (metric) => now.list(metric, "visitors").slice(0, MAX_ROWS);
  const counted = (key) => (key === "referral_visit" ? comparable(period, since.referralVisits) : known);
  const events = now.list("event").map((row) => ({ ...row, previous: counted(row.key) ? (before.events[row.key]?.views ?? 0) : null }));
  return {
    period: shownPeriod(period),
    since,
    total: now.total,
    pages: top("page"),
    countries: top("country"),
    devices: top("device"),
    events,
    commands: now.list("command").slice(0, MAX_ROWS),
    guides: now.list("guide").slice(0, MAX_ROWS),
  };
}

async function campaign(query) {
  const [{ period }, totals] = await Promise.all([context(query), nudgeStats()]);
  return { period: shownPeriod(period), ...totals };
}

const SECTIONS = { overview, sources, referrals, funnel, campaign, shop, visits };
export const STATS_SECTIONS = Object.keys(SECTIONS);

export function stats(section, query) {
  if (!Object.hasOwn(SECTIONS, section)) throw new StoreError(400, "unknown section");
  return cached(`stats:${section}:${query.range}:${query.from ?? ""}:${query.to ?? ""}`, () => SECTIONS[section](query));
}

const progressColumns = ["signups", "by_referral", "connected_hackatime", "created", "shipped", "approved"];
const progressCells = (row) => PROGRESS.map((key) => row[key]);
const keyed = (section, list, label) => ({
  section,
  build: (data) => ({ header: [label, "views", "visitors"], rows: data[list].map((r) => [r.key, r.views, r.visitors]) }),
});

const EXPORTS = {
  days: {
    section: "overview",
    build: (data) => ({ header: ["from_utc", "visitors", "views", "signups", "referred_signups"], rows: data.days.map((r) => [r.at, r.visitors, r.views, r.signups, r.referred]) }),
  },
  sources: {
    section: "sources",
    build: (data) => ({ header: ["source", "seen_as", "visitors", ...progressColumns], rows: data.groups.map((r) => [r.label, r.names.join(" "), r.visitors, ...progressCells(r)]) }),
  },
  links: {
    section: "sources",
    build: (data) => ({ header: ["utm_source", "utm_medium", "utm_campaign", "views", "visitors", ...progressColumns], rows: data.links.map((r) => [r.source, r.medium, r.campaign, r.views, r.visitors, ...progressCells(r)]) }),
  },
  sites: {
    section: "sources",
    build: (data) => ({ header: ["referrer_site", "source", "views", "visitors", ...progressColumns], rows: data.sites.map((r) => [r.host, r.label, r.views, r.visitors, ...progressCells(r)]) }),
  },
  prizes: {
    section: "shop",
    build: (data) => ({ header: ["prize", "orders", "units", "shells"], rows: data.prizes.map((r) => [r.name, r.orders, r.units, r.shells]) }),
  },
  pages: keyed("visits", "pages", "page"),
  countries: keyed("visits", "countries", "country"),
  events: keyed("visits", "events", "event"),
};
export const STATS_EXPORTS = Object.keys(EXPORTS);

export async function statsCsv(name, query) {
  if (!Object.hasOwn(EXPORTS, name)) throw new StoreError(400, "unknown table");
  const { section, build } = EXPORTS[name];
  return toCsv(build(await stats(section, query)));
}

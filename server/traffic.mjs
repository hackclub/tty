import { createHash, randomBytes } from "node:crypto";
import { clientIp, createRateLimiter, json, rateKey, send, sameOrigin } from "./http.mjs";
import { getSession } from "./session.mjs";
import { rsvpStore } from "./rsvp-store.mjs";
import { isRegion } from "../src/lib/regions.mjs";
import { hostOf, utmValue } from "../src/lib/visit-source.mjs";
import { HCA } from "./hca.mjs";

export const RETENTION_DAYS = 30;
export const DAILY_RETENTION_YEARS = 2;
export const MAX_DAILY_KEYS = 200;
export const CLIENT_EVENTS = ["view", "login_started", "referral_link_copied", "terminal_command", "guide_viewed", "gallery_viewed", "shop_region_changed"];
export const SERVER_EVENTS = ["login_completed", "hackatime_connected", "project_created", "project_shipped", "order_placed", "order_limit_hit", "review_approved_t1", "review_approved_t2", "referral_visit"];

const MAX_BODY = 1024;
const MAX_PATH = 60;
const AGGREGATE_EVERY_MS = 10 * 60_000;
const COUNTRY_HEADERS = ["cf-ipcountry", "x-vercel-ip-country", "x-country-code", "x-geo-country"];
const BOT = /bot|crawl|spider|slurp|preview|headless|lighthouse|curl|wget|python|node-fetch|undici|axios|go-http|java\/|httpclient|monitor|uptime|pingdom|scrapy|phantom|puppeteer|playwright|facebookexternalhit|embedly|whatsapp|telegram/i;
const ARGS = {
  terminal_command: (value) => /^[a-z][a-z0-9-]{0,23}$/.test(value),
  guide_viewed: (value) => /^[a-z0-9-]{1,60}$/.test(value),
  shop_region_changed: (value) => isRegion(value),
};
const HACKATIME = "https://hackatime.hackclub.com";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS traffic_events (
  id bigserial PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  kind text NOT NULL CHECK (kind IN ('view', 'event')),
  name text NOT NULL,
  path text,
  utm_source text,
  utm_medium text,
  utm_campaign text,
  has_ref boolean NOT NULL DEFAULT false,
  ref_host text,
  device text,
  country text,
  logged_in boolean NOT NULL DEFAULT false,
  visitor text,
  arg text,
  server boolean NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS traffic_events_at ON traffic_events (at);
CREATE TABLE IF NOT EXISTS traffic_daily (
  day date NOT NULL,
  metric text NOT NULL,
  key text NOT NULL,
  views integer NOT NULL DEFAULT 0,
  visitors integer NOT NULL DEFAULT 0,
  PRIMARY KEY (day, metric, key)
);
CREATE INDEX IF NOT EXISTS traffic_daily_metric ON traffic_daily (metric, day);
`;

const EVENT_COLUMNS = "id, at, kind, name, path, utm_source, utm_medium, utm_campaign, has_ref, ref_host, device, country, logged_in, visitor, arg";

const METRIC_ROWS = `
visits AS (
  SELECT day, visitor, count(*) AS views,
    coalesce((array_agg(CASE WHEN utm_source IS NOT NULL THEN 'utm:' || utm_source ELSE 'ref:' || ref_host END ORDER BY at, id)
      FILTER (WHERE utm_source IS NOT NULL OR (ref_host IS NOT NULL AND ref_host <> ALL ($2::text[]))))[1], 'direct') AS source
  FROM raw WHERE kind = 'view' AND visitor IS NOT NULL GROUP BY day, visitor
),
rows AS (
  SELECT day, 'total' AS metric, '' AS key, count(*) AS views, count(DISTINCT visitor) AS visitors FROM raw WHERE kind = 'view' GROUP BY day
  UNION ALL SELECT day, 'page', path, count(*), count(DISTINCT visitor) FROM raw WHERE kind = 'view' AND path IS NOT NULL GROUP BY day, path
  UNION ALL SELECT day, 'referrer', ref_host, count(*), count(DISTINCT visitor) FROM raw WHERE kind = 'view' AND ref_host IS NOT NULL GROUP BY day, ref_host
  UNION ALL SELECT day, 'utm', concat_ws('|', coalesce(utm_source, ''), coalesce(utm_medium, ''), coalesce(utm_campaign, '')), count(*), count(DISTINCT visitor)
    FROM raw WHERE kind = 'view' AND (utm_source IS NOT NULL OR utm_medium IS NOT NULL OR utm_campaign IS NOT NULL) GROUP BY day, 3
  UNION ALL SELECT day, 'device', device, count(*), count(DISTINCT visitor) FROM raw WHERE kind = 'view' AND device IS NOT NULL GROUP BY day, device
  UNION ALL SELECT day, 'country', country, count(*), count(DISTINCT visitor) FROM raw WHERE kind = 'view' AND country IS NOT NULL GROUP BY day, country
  UNION ALL SELECT day, 'auth', CASE WHEN logged_in THEN 'in' ELSE 'out' END, count(*), count(DISTINCT visitor) FROM raw WHERE kind = 'view' GROUP BY day, 3
  UNION ALL SELECT day, 'ref', 'present', count(*), count(DISTINCT visitor) FROM raw WHERE has_ref AND (kind = 'view' OR name = 'referral_visit') GROUP BY day
  UNION ALL SELECT day, 'source', source, sum(views), count(*) FROM visits GROUP BY day, source
  UNION ALL SELECT day, 'event', name, count(*), count(DISTINCT visitor) FROM raw WHERE kind = 'event' GROUP BY day, name
  UNION ALL SELECT day, 'command', arg, count(*), count(DISTINCT visitor) FROM raw WHERE kind = 'event' AND name = 'terminal_command' AND arg IS NOT NULL GROUP BY day, arg
  UNION ALL SELECT day, 'guide', arg, count(*), count(DISTINCT visitor) FROM raw WHERE kind = 'event' AND name = 'guide_viewed' AND arg IS NOT NULL GROUP BY day, arg
  UNION ALL SELECT day, 'region', arg, count(*), count(DISTINCT visitor) FROM raw WHERE kind = 'event' AND name = 'shop_region_changed' AND arg IS NOT NULL GROUP BY day, arg
)`;

const AGGREGATE = `
WITH raw AS (SELECT (at AT TIME ZONE 'UTC')::date AS day, ${EVENT_COLUMNS} FROM traffic_events WHERE at >= ($1::date::timestamp AT TIME ZONE 'UTC')),
${METRIC_ROWS}
INSERT INTO traffic_daily (day, metric, key, views, visitors) SELECT day, metric, key, views::int, visitors::int FROM rows
`;

const WINDOW = `
WITH raw AS (SELECT DATE '2000-01-01' AS day, ${EVENT_COLUMNS} FROM traffic_events WHERE at >= $1::timestamptz AND at < $3::timestamptz),
${METRIC_ROWS}
SELECT metric, key, views::int AS views, visitors::int AS visitors FROM rows
`;

const FOLD_KEYS = `
WITH ranked AS (
  SELECT day, metric, key, row_number() OVER (PARTITION BY day, metric ORDER BY views DESC, key) AS rn
  FROM traffic_daily WHERE day >= $1::date AND key <> 'other'
),
folded AS (
  DELETE FROM traffic_daily t USING ranked r
  WHERE t.day = r.day AND t.metric = r.metric AND t.key = r.key AND r.rn > $2
  RETURNING t.day, t.metric, t.views, t.visitors
)
INSERT INTO traffic_daily (day, metric, key, views, visitors)
SELECT day, metric, 'other', sum(views)::int, sum(visitors)::int FROM folded GROUP BY day, metric
ON CONFLICT (day, metric, key) DO UPDATE SET views = traffic_daily.views + EXCLUDED.views, visitors = traffic_daily.visitors + EXCLUDED.visitors
`;

let ready = null;

export async function trafficDb() {
  const pool = await rsvpStore.db();
  ready ??= pool
    .query(SCHEMA)
    .then(() => {})
    .catch((err) => {
      ready = null;
      throw err;
    });
  await ready;
  return pool;
}

let salt = { day: "", value: null };

function saltFor(day) {
  if (salt.day !== day) salt = { day, value: randomBytes(16) };
  return salt.value;
}

export function visitorHash(ip, userAgent, now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  return createHash("sha256").update(saltFor(day)).update(`${ip}|${userAgent}`).digest("hex").slice(0, 16);
}

export function isBot(userAgent) {
  return !userAgent || userAgent.length > 400 || BOT.test(userAgent);
}

export function deviceClass(userAgent) {
  return /Mobi|Android|iPhone|iPad|iPod/i.test(userAgent) ? "mobile" : "desktop";
}

export function normalizePath(raw) {
  if (typeof raw !== "string") return "/other";
  const bare = raw.split(/[?#]/)[0].toLowerCase().replace(/\.html$/, "").replace(/\/index$/, "");
  if (!/^\/[a-z0-9\-_/]*$/.test(bare)) return "/other";
  const segments = bare.split("/").filter(Boolean).slice(0, 2);
  const path = `/${segments.join("/")}`;
  return path.length > MAX_PATH ? "/other" : path;
}

export function utmOf(search) {
  const params = new URLSearchParams(typeof search === "string" ? search.slice(0, 400) : "");
  const pick = (name) => utmValue(params.get(name));
  return { source: pick("utm_source"), medium: pick("utm_medium"), campaign: pick("utm_campaign"), hasRef: params.has("ref") };
}

export function referrerHost(raw, ignored) {
  const host = hostOf(raw);
  return host && !ignored.includes(host) ? host : null;
}

export const returnHosts = () => [hostOf(HCA), hostOf(process.env.HACKATIME_URL || HACKATIME)].filter(Boolean);

export const trackingRefused = (req) => req.headers.dnt === "1" || req.headers["sec-gpc"] === "1";

export function countryOf(headers) {
  for (const name of COUNTRY_HEADERS) {
    const value = String(headers[name] ?? "").toUpperCase();
    if (/^[A-Z]{2}$/.test(value) && value !== "XX" && value !== "T1") return value;
  }
  return null;
}

export function ownHosts(req) {
  const hosts = [String(req.headers.host ?? "").split(":")[0].toLowerCase().replace(/^www\./, "")];
  try {
    if (process.env.APP_URL) hosts.push(new URL(process.env.APP_URL).hostname.toLowerCase().replace(/^www\./, ""));
  } catch {}
  return hosts;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new Error("too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

export async function insertEvent(row, db = null) {
  const pool = db ?? (await trafficDb());
  await pool.query(
    `INSERT INTO traffic_events (at, kind, name, path, utm_source, utm_medium, utm_campaign, has_ref, ref_host, device, country, logged_in, visitor, arg, server)
     VALUES (coalesce($1, now()), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
    [row.at ?? null, row.kind, row.name, row.path ?? null, row.utmSource ?? null, row.utmMedium ?? null, row.utmCampaign ?? null, row.hasRef ?? false, row.refHost ?? null, row.device ?? null, row.country ?? null, row.loggedIn ?? false, row.visitor ?? null, row.arg ?? null, row.server ?? false],
  );
}

export function serverEvent(name, arg = null) {
  if (!SERVER_EVENTS.includes(name)) return;
  insertEvent({ kind: "event", name, arg, loggedIn: true, server: true }).catch((err) => console.error("traffic event failed:", err?.message ?? err));
}

export async function windowMetrics(from, to) {
  const db = await trafficDb();
  return (await db.query(WINDOW, [from, returnHosts(), to])).rows;
}

export async function aggregateTraffic({ from, recentDays } = {}) {
  const db = await trafficDb();
  const { rows } = await db.query("SELECT to_char(min(at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS first FROM traffic_events");
  const first = rows[0].first;
  if (!first && !from) return { from: null };
  const earliest = from && (!first || from < first) ? from : first;
  const recent = recentDays ? new Date(Date.now() - (recentDays - 1) * 86_400_000).toISOString().slice(0, 10) : "";
  const start = recent > earliest ? recent : earliest;
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    // both pods aggregate on start; the one that loses the lock skips, the other's run covers it
    const { rows: lock } = await client.query("SELECT pg_try_advisory_xact_lock(hashtext('traffic_daily_aggregate')) AS got");
    if (!lock[0].got) {
      await client.query("ROLLBACK");
      return { from: start, skipped: true };
    }
    await client.query("DELETE FROM traffic_daily WHERE day >= $1::date", [start]);
    await client.query(AGGREGATE, [start, returnHosts()]);
    await client.query(FOLD_KEYS, [start, MAX_DAILY_KEYS]);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  return { from: start };
}

export async function purgeRawTraffic() {
  const db = await trafficDb();
  const { rowCount } = await db.query(
    `DELETE FROM traffic_events WHERE at < (date_trunc('day', now() AT TIME ZONE 'UTC') - make_interval(days => $1)) AT TIME ZONE 'UTC'`,
    [RETENTION_DAYS],
  );
  return rowCount;
}

export async function purgeOldDaily() {
  const db = await trafficDb();
  const { rowCount } = await db.query("DELETE FROM traffic_daily WHERE day < (now() AT TIME ZONE 'UTC')::date - make_interval(years => $1)", [DAILY_RETENTION_YEARS]);
  return rowCount;
}

let lastRun = 0;
let running = null;

async function runRefresh(recentDays) {
  await aggregateTraffic({ recentDays });
  if (recentDays) return;
  await purgeRawTraffic();
  await purgeOldDaily();
}

export async function refreshTraffic({ maxAgeMs = 0, recentDays } = {}) {
  if (running && maxAgeMs) return running;
  if (Date.now() - lastRun < maxAgeMs) return;
  lastRun = Date.now();
  const run = runRefresh(recentDays).finally(() => {
    if (running === run) running = null;
  });
  running = run;
  return run;
}

export function startTrafficJob() {
  const run = () => refreshTraffic().catch((err) => console.error("traffic aggregation failed:", err?.message ?? err));
  setTimeout(run, 15_000).unref();
  setInterval(run, AGGREGATE_EVERY_MS).unref();
}

export function createReferralVisits({ sink = insertEvent, limit = 60, now = () => new Date() } = {}) {
  const allowed = createRateLimiter({ limit, windowMs: 60_000 });
  return (req) => {
    const ip = clientIp(req);
    const userAgent = String(req.headers["user-agent"] ?? "");
    const prefetch = /prefetch|prerender/i.test(String(req.headers["sec-purpose"] ?? req.headers.purpose ?? ""));
    if (trackingRefused(req) || prefetch || isBot(userAgent) || !allowed(rateKey(ip))) return false;
    const row = {
      kind: "event",
      name: "referral_visit",
      path: "/",
      hasRef: true,
      device: deviceClass(userAgent),
      country: countryOf(req.headers),
      loggedIn: Boolean(getSession(req)),
      visitor: visitorHash(ip, userAgent, now()),
      server: true,
    };
    Promise.resolve(sink(row)).catch((err) => console.error("traffic record failed:", err?.message ?? err));
    return true;
  };
}

export function createBeacon({ sink = insertEvent, limit = 60, now = () => new Date() } = {}) {
  const allowed = createRateLimiter({ limit, windowMs: 60_000 });
  return async (req, res) => {
    if (req.method !== "POST") return json(res, 405, { error: "method not allowed" });
    if (!sameOrigin(req)) return json(res, 403, { error: "forbidden" });
    const ip = clientIp(req);
    if (!allowed(rateKey(ip))) return send(res, 429, "", { "retry-after": "60", "cache-control": "no-store" });
    const done = () => send(res, 204, "", { "cache-control": "no-store" });
    if (trackingRefused(req)) return done();
    const userAgent = String(req.headers["user-agent"] ?? "");
    if (isBot(userAgent)) return done();
    let body;
    try {
      body = JSON.parse(await readBody(req));
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("shape");
    } catch {
      return json(res, 400, { error: "invalid body" });
    }
    const name = body.e;
    if (!CLIENT_EVENTS.includes(name)) return json(res, 400, { error: "unknown event" });
    const check = ARGS[name];
    const arg = check ? (typeof body.a === "string" && check(body.a) ? body.a : null) : null;
    if (check && arg === null) return done();
    const when = now();
    const utm = utmOf(body.q);
    const row = {
      kind: name === "view" ? "view" : "event",
      name,
      path: normalizePath(body.p),
      utmSource: utm.source,
      utmMedium: utm.medium,
      utmCampaign: utm.campaign,
      hasRef: utm.hasRef,
      refHost: referrerHost(body.r, [...ownHosts(req), ...returnHosts()]),
      device: deviceClass(userAgent),
      country: countryOf(req.headers),
      loggedIn: Boolean(getSession(req)),
      visitor: visitorHash(ip, userAgent, when),
      arg,
    };
    if (row.kind === "event") {
      row.utmSource = row.utmMedium = row.utmCampaign = null;
      row.refHost = null;
    }
    try {
      await sink(row);
    } catch (err) {
      console.error("traffic record failed:", err?.message ?? err);
    }
    return done();
  };
}

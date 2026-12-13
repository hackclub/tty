import { person, shells } from "./shape.mjs";

const DAY = 86_400_000;
const HOUR = 3_600_000;
const MAX_FULFILLERS = 20;

export const AGE_BUCKETS = [
  { key: "0_3", min: 0, max: 3 },
  { key: "3_7", min: 3, max: 7 },
  { key: "7_14", min: 7, max: 14 },
  { key: "14_30", min: 14, max: 30 },
  { key: "30_plus", min: 30, max: null },
];

export function mondayOf(date) {
  const day = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  return new Date(day - ((new Date(day).getUTCDay() + 6) % 7) * DAY);
}

export const windowStart = (now, weeks) => new Date(mondayOf(now).getTime() - (weeks - 1) * 7 * DAY);

function percentile(sorted, fraction) {
  if (!sorted.length) return null;
  const at = (sorted.length - 1) * fraction;
  const lower = sorted[Math.floor(at)];
  const upper = sorted[Math.ceil(at)];
  return Math.round((lower + (upper - lower) * (at - Math.floor(at))) * 10) / 10;
}

// fulfilled: [{ createdAt, fulfilledAt, by, byName }], dates as Date
export function buildWindow({ now, weeks, targetDays, openCreatedAt, placedAt, fulfilled }) {
  const start = windowStart(now, weeks);
  const ages = openCreatedAt.map((d) => (now - d) / DAY);
  const series = Array.from({ length: weeks }, (_, i) => ({ week: new Date(start.getTime() + i * 7 * DAY).toISOString().slice(0, 10), placed: 0, fulfilled: 0 }));
  const weekOf = (d) => series[Math.floor((d - start) / (7 * DAY))];
  for (const d of placedAt) {
    const row = weekOf(d);
    if (row) row.placed += 1;
  }
  const inRange = fulfilled.filter((f) => f.fulfilledAt >= start && f.fulfilledAt <= now);
  const counts = new Map();
  for (const f of inRange) {
    const row = weekOf(f.fulfilledAt);
    if (row) row.fulfilled += 1;
    if (f.by) counts.set(f.by, { name: f.byName ?? counts.get(f.by)?.name ?? null, n: (counts.get(f.by)?.n ?? 0) + 1 });
  }
  const hours = inRange.map((f) => Math.max(0, (f.fulfilledAt - f.createdAt) / HOUR)).sort((a, b) => a - b);
  const oldest = openCreatedAt.reduce((min, d) => (min === null || d < min ? d : min), null);
  return {
    generated_at: now.toISOString(),
    weeks,
    target_days: targetDays,
    open: {
      count: ages.length,
      oldest_at: oldest ? oldest.toISOString() : null,
      past_target: ages.filter((a) => a >= targetDays).length,
      buckets: AGE_BUCKETS.map((b) => ({ key: b.key, min_days: b.min, max_days: b.max, count: ages.filter((a) => a >= b.min && (b.max === null || a < b.max)).length })),
    },
    fulfilled: { count: inRange.length, median_hours: percentile(hours, 0.5), p90_hours: percentile(hours, 0.9) },
    series,
    fulfillers: [...counts]
      .sort((a, b) => b[1].n - a[1].n)
      .slice(0, MAX_FULFILLERS)
      .map(([slackId, { name, n }]) => ({ user: person(slackId, name), fulfilled: n })),
  };
}

export async function loadWindow(db, { now = new Date(), weeks, targetDays }) {
  const start = windowStart(now, weeks);
  const [open, placed, done] = await Promise.all([
    db.query("SELECT created_at, quantity, hours FROM orders WHERE status = 'pending'"),
    db.query("SELECT created_at FROM orders WHERE created_at >= $1", [start]),
    db.query(
      `SELECT o.created_at, f.at AS fulfilled_at, f.actor_slack_id, a.name AS actor_display
       FROM orders o
       JOIN LATERAL (SELECT l.at, l.actor_slack_id FROM admin_log l WHERE l.target = 'order:' || o.id AND l.action = 'order.fulfil' ORDER BY l.at DESC, l.id DESC LIMIT 1) f ON true
       LEFT JOIN rsvps a ON a.slack_id = f.actor_slack_id
       WHERE o.status = 'fulfilled' AND f.at >= $1`,
      [start],
    ),
  ]);
  const window = buildWindow({
    now,
    weeks,
    targetDays,
    openCreatedAt: open.rows.map((r) => new Date(r.created_at)),
    placedAt: placed.rows.map((r) => new Date(r.created_at)),
    fulfilled: done.rows.map((r) => ({ createdAt: new Date(r.created_at), fulfilledAt: new Date(r.fulfilled_at), by: r.actor_slack_id, byName: r.actor_display })),
  });
  const units = open.rows.reduce((sum, r) => sum + Number(r.quantity), 0);
  const cost = shells(open.rows.reduce((sum, r) => sum + Number(r.hours), 0));
  return { ...window, open: { ...window.open, units, cost } };
}

import { DASHBOARD_RANGES, dashboard } from "../../admin-insights.mjs";
import { choice } from "../fields.mjs";
import { iso } from "../shape.mjs";

const HREFS = {
  t1: "projects?status=submitted",
  t2: "projects?status=submitted",
  orders: "orders?status=pending",
  unified: "unified?status=failed",
  thesis_ship_failed: "submissions?status=failed",
  hours_held: "projects/hours-holds",
  dms: "projects",
  referrals: "referrals?flagged=1",
};

const UNITS = { shells: "currency" };

export default [
  {
    method: "GET",
    pattern: "/overview",
    module: "overview",
    action: "get",
    query: { range: choice(Object.keys(DASHBOARD_RANGES), { required: false, fallback: "7d" }) },
    async handler(ctx) {
      const d = await dashboard(ctx.query.range);
      const queues = { t1: d.queues.t1, t2: d.queues.t2, changes: d.queues.changes, orders: d.queues.orders };
      if (d.queues.unified) {
        queues.unified_failed = d.queues.unified.failed;
        queues.unified_pending = d.queues.unified.pending;
      }
      if (typeof d.queues.thesisShipFailed === "number") queues.thesis_ship_failed = d.queues.thesisShipFailed;
      return {
        range: d.range,
        generated_at: iso(d.generatedAt),
        metrics: d.metrics.map((m) => ({ key: m.key, label: m.label, value: m.value, previous: m.previous, unit: UNITS[m.unit] ?? m.unit, change: m.change })),
        queues,
        attention: d.attention.map((a) => ({ key: a.key, label: a.label, count: a.count, since: a.since ?? null, severity: a.severity, href: HREFS[a.key] ?? "overview" })),
        trend: d.trend.map((r) => ({ day: r.day, signups: r.signups, shipped: r.shipped })),
      };
    },
  },
];

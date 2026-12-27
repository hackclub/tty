import { RANGES, analytics, listSignups } from "../../admin-insights.mjs";
import { liability, trafficReport, trafficTable } from "../../admin-traffic.mjs";
import { choice } from "../fields.mjs";
import { iso } from "../shape.mjs";

const series = (key, label, unit, days, pick) => ({ key, label, unit, points: days.map((d) => ({ day: d.day, value: Number(pick(d)) })) });

const table = (key, label, columns, rows) => ({ key, label, columns: columns.map(([k, l, unit]) => ({ key: k, label: l, unit })), rows });

const MAKER_FUNNEL = ["signed_up", "created", "hackatime", "shipped", "passed_t1", "approved"];

function trafficTables(report) {
  const make = (name, label, units) => {
    const t = trafficTable(report, name);
    const columns = t.header.map((h, i) => [h, h.replace(/_/g, " "), units[i] ?? "count"]);
    return table(`traffic_${name}`, label, columns, t.rows.map((row) => Object.fromEntries(t.header.map((h, i) => [h, row[i]]))));
  };
  return [
    make("pages", "Top pages", ["text"]),
    make("referrers", "Referrers", ["text"]),
    make("countries", "Countries", ["text"]),
    make("utm", "UTM links", ["text", "text", "text"]),
    make("referrals", "Referral links", []),
    make("funnel", "Traffic funnel", ["text", "count", "percent", "percent", "count"]),
  ];
}

export default [
  {
    method: "GET",
    pattern: "/analytics",
    module: "analytics",
    action: "get",
    query: { range: choice(Object.keys(RANGES), { required: false, fallback: "7d" }) },
    async handler(ctx) {
      const range = ctx.query.range;
      const [a, traffic, owed, signups] = await Promise.all([
        analytics(range),
        trafficReport({ range }),
        liability(),
        listSignups({ q: "", sort: "joined", dir: "desc", filters: {}, offset: 0 }),
      ]);
      const stages = ["building", "t1", "t2", "changes", "approved", "rejected"];
      return {
        range,
        generated_at: iso(a.generatedAt),
        series: [
          series("signups", "Signups", "count", a.signups.days, (d) => d.signups),
          series("signups_referred", "Referred signups", "count", a.signups.days, (d) => d.referred),
          ...stages.map((s) => series(`projects_${s}`, `Projects created, now ${s}`, "count", a.projects, (d) => d[s])),
          series("shells_earned", "Shells earned", "shells", a.shells.days, (d) => d.earned),
          series("shells_spent", "Shells spent", "shells", a.shells.days, (d) => d.spent),
          series("orders", "Orders", "count", a.shells.days, (d) => d.orders),
          series("reviews_t1", "T1 decisions", "count", a.reviews.days, (d) => d.t1),
          series("reviews_t2", "T2 decisions", "count", a.reviews.days, (d) => d.t2),
          series("visitors", "Visitors", "count", traffic.days, (d) => d.visitors),
          series("views", "Page views", "count", traffic.days, (d) => d.views),
        ],
        tables: [
          table("funnel", "Maker funnel", [["step", "Step", "text"], ["count", "Makers", "count"]], MAKER_FUNNEL.map((key) => a.funnel.find((f) => f.key === key)).map((f) => ({ step: f.label, count: f.n }))),
          table(
            "prizes",
            "Top prizes",
            [["prize", "Prize", "text"], ["orders", "Orders", "count"], ["units", "Units", "count"], ["shells", "Shells", "shells"]],
            a.prizes.map((p) => ({ prize: p.name, orders: p.orders, units: p.quantity, shells: p.shells })),
          ),
          table(
            "earn_rates",
            "Locked earn rates",
            [["rate", "Shells per hour", "shells"], ["projects", "Projects", "count"], ["shells", "Shells", "shells"]],
            a.rates.map((r) => ({ rate: r.rate, projects: r.projects, shells: r.shells })),
          ),
          table(
            "liability",
            "Shell liability",
            [["metric", "Metric", "text"], ["value", "Value", "shells"]],
            [
              { metric: "issued", value: owed.issued },
              { metric: "spent", value: owed.spent },
              { metric: "clawed_back", value: owed.clawedBack },
              { metric: "reserved", value: owed.reserved },
              { metric: "outstanding", value: owed.outstanding },
            ],
          ),
          table(
            "signups_recent",
            "Newest signups",
            [["slack_id", "Slack ID", "text"], ["name", "Name", "text"], ["joined_at", "Joined", "time"], ["projects", "Projects", "count"], ["approved_hours", "Approved hours", "hours"], ["furthest", "Furthest stage", "text"]],
            signups.signups.slice(0, 25).map((s) => ({ slack_id: s.slackId, name: s.name, joined_at: iso(s.joinedAt), projects: s.projects, approved_hours: s.approvedHours, furthest: s.furthest })),
          ),
          ...trafficTables(traffic),
        ],
      };
    },
  },
];

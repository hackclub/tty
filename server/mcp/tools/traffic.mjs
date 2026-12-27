import { z } from "zod";
import { TRAFFIC_RANGES, TRAFFIC_TABLES, liability, trafficReport, trafficTable } from "../../admin-traffic.mjs";
import { SIGNUP_FILTERS, SIGNUP_SORTS, referralsExport, signupsExport } from "../../admin-insights.mjs";
import { stats } from "../../admin-stats.mjs";
import { StoreError } from "../../app-store.mjs";
import { readTool } from "../define.mjs";

const asObjects = ({ header, rows }) => ({ columns: header, rows: rows.map((row) => Object.fromEntries(header.map((name, i) => [name, row[i] ?? null]))) });

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "a date like 2026-12-07");
const rangeInput = {
  range: z.enum(Object.keys(TRAFFIC_RANGES)).default("7d").describe("today (24h), 7d, 30d, all or custom; days are UTC"),
  from: date.optional().describe("first day, only with range custom"),
  to: date.optional().describe("last day, only with range custom"),
};
const query = (a) => ({ range: a.range ?? "7d", from: a.from ?? "", to: a.to ?? "" });

export function trafficTools() {
  return [
    readTool({
      name: "traffic_summary",
      title: "Traffic summary",
      description:
        "First-party traffic and product numbers for a period compared with the period before: visitors (unique per day), page views, signups, orders, order value, top pages, referrers, UTM campaigns, devices, countries, named events, terminal command counts, guide and gallery views. Contains no personal data. Read only.",
      minRole: "admin",
      input: rangeInput,
      run: async (_actor, a) => {
        const r = await trafficReport(query(a));
        return {
          period: r.period,
          totals: r.totals,
          authShare: r.authShare,
          referralLinkPresent: r.refPresent,
          pages: r.pages.slice(0, 10),
          referrers: r.referrers.slice(0, 10),
          utm: r.utm.slice(0, 10),
          devices: r.devices,
          countries: r.countries.slice(0, 10),
          events: r.events,
          commands: r.commands.slice(0, 15),
          guides: r.guides.slice(0, 10),
          galleryViews: r.galleryViews,
          guideViews: r.guideViews,
          shop: r.shop,
          referrals: r.referrals,
        };
      },
    }),
    readTool({
      name: "funnel",
      title: "Conversion funnel",
      description:
        "The funnel from landing page visitors through login started, signed up, Hackatime connected, project created, shipped, passed T1, approved at T2 and first order, with counts. Each step says what it counts: the first two are visitors per day and the rest are accounts, so a ratio across that line means little. Also conversion from the first and previous step, drop-off and the previous period. Read only.",
      minRole: "admin",
      input: rangeInput,
      run: async (_actor, a) => {
        const r = await trafficReport(query(a));
        return { period: r.period, funnel: r.funnel, previous: r.funnelPrevious };
      },
    }),
    readTool({
      name: "signup_sources",
      title: "Signup sources",
      description:
        "Where visitors and signups came from in a period: grouped sources, UTM links and referring sites, each with visitors, signups, signups that used a referral code, and how many of those signups connected Hackatime, created, shipped and got approved so far. Signups from before sources were kept are counted as not recorded. Contains no personal data. Read only.",
      minRole: "admin",
      input: rangeInput,
      run: (_actor, a) => stats("sources", query(a)),
    }),
    readTool({
      name: "traffic_table",
      title: "Traffic table rows",
      description: "One full table behind the traffic and funnel pages as JSON rows instead of CSV (the same data the CSV export gives, not cut to the top few). Tables: " + TRAFFIC_TABLES.join(", ") + ". Contains no personal data. Read only.",
      minRole: "admin",
      input: { table: z.enum(TRAFFIC_TABLES), ...rangeInput },
      target: (a) => `traffic:${a.table}`,
      run: async (_actor, a) => {
        const report = await trafficReport(query(a));
        const found = trafficTable(report, a.table);
        if (!found) throw new StoreError(400, "unknown table");
        return { table: a.table, period: report.period, ...asObjects(found) };
      },
    }),
    readTool({
      name: "export_signups",
      makerText: true,
      title: "Export signups as rows",
      description: "Every account matching the filters as JSON rows, like the signups CSV export (name, joined date, source, referrer, projects, furthest stage, approved hours, Hackatime link, whether identity is complete; no identity data). Refuses with 413 above the export limit, so narrow the filters. The export is logged. Read only.",
      minRole: "admin",
      input: {
        q: z.string().max(100).optional(),
        sort: z.enum(Object.keys(SIGNUP_SORTS)).default("joined"),
        dir: z.enum(["asc", "desc"]).default("desc"),
        source: z.enum(Object.keys(SIGNUP_FILTERS.source)).optional(),
        project: z.enum(["yes", "no"]).optional(),
        approved: z.enum(["yes", "no"]).optional(),
        hackatime: z.enum(["yes", "no"]).optional(),
        identity: z.enum(["yes", "no"]).optional(),
      },
      target: () => "signups:export",
      run: async (actor, a) =>
        asObjects(
          await signupsExport(actor, {
            q: a.q ?? "",
            sort: a.sort,
            dir: a.dir,
            filters: { source: a.source ?? "", project: a.project ?? "", approved: a.approved ?? "", hackatime: a.hackatime ?? "", identity: a.identity ?? "" },
          }),
        ),
    }),
    readTool({
      name: "export_referrals",
      makerText: true,
      title: "Export the referral leaderboard as rows",
      description: "Every referrer with their code, referral counts (active and passive) and shells earned from each reward, as JSON rows like the referrals CSV export. The export is logged. Read only.",
      minRole: "admin",
      input: {},
      target: () => "referrals:export",
      run: async (actor) => asObjects(await referralsExport(actor)),
    }),
    readTool({
      name: "shell_liability",
      title: "Shell liability",
      description:
        "Shells issued, spent and outstanding, with the outstanding liability in dollars at the base rate, plus pending order value. Read only.",
      minRole: "admin",
      input: {},
      run: () => liability(),
    }),
  ];
}

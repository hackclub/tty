import { z } from "zod";
import { TRAFFIC_RANGES, liability, trafficReport } from "../../admin-traffic.mjs";
import { readTool } from "../define.mjs";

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
        "The funnel from landing page visitors through login started, signed up, Hackatime connected, project created, shipped, passed T1, approved at T2 and first order, with counts, conversion from the first and previous step, drop-off and the previous period. Read only.",
      minRole: "admin",
      input: rangeInput,
      run: async (_actor, a) => {
        const r = await trafficReport(query(a));
        return { period: r.period, funnel: r.funnel, previous: r.funnelPrevious };
      },
    }),
    readTool({
      name: "shell_liability",
      title: "Shell liability",
      description:
        "Shells issued, spent and outstanding, with the outstanding liability in dollars at the base rate, at the current rate and in the worst case (highest of base and promo), plus pending order value. Read only.",
      minRole: "admin",
      input: {},
      run: () => liability(),
    }),
  ];
}

import { ACTIVE_REFERRAL_HOURS } from "../../app-store.mjs";
import { PAGE_SIZE } from "../../admin-store.mjs";
import { referralOverview, referrerDetail } from "../../admin-insights.mjs";
import { isSlackId } from "../../slack-invite.mjs";
import { flag, notFound, text } from "../fields.mjs";
import { iso, pageBody, person, shells } from "../shape.mjs";

const PAGE = PAGE_SIZE;

async function list(ctx) {
  const { flagged = false, q = "" } = ctx.query;
  const data = [];
  let found;
  for (let offset = ctx.page.offset; data.length < ctx.page.limit; offset += PAGE) {
    found = await referralOverview({ flagged, q: q.toLowerCase(), offset });
    data.push(...found.leaders);
    if (found.leaders.length < PAGE) break;
  }
  const rows = data.slice(0, ctx.page.limit).map((r) => ({
    referrer: person(r.slackId, r.name),
    code: r.code,
    referred: r.referrals,
    active: r.active,
    passive: r.passive,
    earned: shells(r.earnedPassive + r.earnedActive),
    latest_at: iso(r.latest),
    flags: r.flags.map((f) => ({ code: f.code, title: f.title, detail: f.detail })),
  }));
  const t = found.totals;
  const totals = { codes: t.codes, referred: t.referrals, referrers: t.referrers, active: t.active, passive: t.passive, earned: shells(t.earnedPassive + t.earnedActive), active_hours: ACTIVE_REFERRAL_HOURS, flagged: found.flaggedCount };
  return { ...pageBody(rows, { ...ctx.page, total: found.total }), totals };
}

async function get(ctx) {
  const id = ctx.params.referrer_id;
  if (id.length > 32 || !isSlackId(id)) throw notFound("No such referrer.");
  const d = await referrerDetail(id);
  return {
    referrer: { ...person(d.referrer.slackId, d.referrer.name), code: d.referrer.code },
    referred: d.referred.map((r) => ({
      ...person(r.slackId, r.name),
      referred_at: iso(r.referredAt),
      approved_hours: r.approvedHours,
      projects: r.projects,
      active: r.active,
    })),
    active_hours: d.activeHours,
  };
}

export default [
  { method: "GET", pattern: "/referrals", module: "referrals", action: "list", list: true, query: { flagged: flag({ required: false }), q: text({ max: 100, required: false }) }, handler: list },
  { method: "GET", pattern: "/referrals/:referrer_id", module: "referrals", action: "get", handler: get },
];

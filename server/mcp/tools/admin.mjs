import { z } from "zod";
import { StoreError } from "../../app-store.mjs";
import { ORDER_STATUSES, PROJECT_STATUSES, adminStore } from "../../admin-store.mjs";
import { DASHBOARD_RANGES, RANGES, SIGNUP_FILTERS, SIGNUP_SORTS, analytics, dashboard, listSignups, referralOverview, referrerDetail } from "../../admin-insights.mjs";
import { note } from "../../review-input.mjs";
import { saveShopSettings, shopSettings } from "../../shop-settings.mjs";
import { shippingDetails } from "../../shipping-details.mjs";
import { report as envReport } from "../../env-check.mjs";
import { grantRole, removeRole, team } from "../../roles.mjs";
import { retryUnifiedPush, unifiedOverview } from "../../unified.mjs";
import { listFailedThesisShips, retryThesisShip, thesisShipFor } from "../../thesis/ship-queue.mjs";
import { listHoursHolds, releaseHoursHold } from "../../thesis/hours-hold.mjs";
import { idSchema, offsetSchema, orderDetailOutput, orderOutput, pick, querySchema, readTool, shippingOutput, slackIdSchema, userDetailOutput, writeTool } from "../define.mjs";
import { listTokens, revokeToken } from "../tokens.mjs";

const ORDER_ACTION = z.enum(["fulfil", "reject", "reopen"]);

const unifiedWithoutPayload = async () => {
  const overview = await unifiedOverview();
  return { ...overview, pushes: overview.pushes.map(({ payload, ...push }) => push) };
};

export const adminTools = [
  readTool({
    name: "get_overview",
    title: "Dashboard overview",
    description: "The admin dashboard numbers: signups, projects, review queue health, orders and shells for the last 7 or 30 days, with changes against the previous period. Read only.",
    minRole: "admin",
    input: { range: z.enum(Object.keys(DASHBOARD_RANGES)).default("7d") },
    run: (_actor, a) => dashboard(a.range),
  }),
  readTool({
    name: "get_analytics",
    title: "Analytics",
    description: "Daily series and funnels for signups, projects, reviews, orders and referrals over 7 days, 30 days or all time. Read only.",
    minRole: "admin",
    input: { range: z.enum(Object.keys(RANGES)).default("30d") },
    run: (_actor, a) => analytics(a.range),
  }),
  readTool({
    name: "list_signups",
    makerText: true,
    title: "List signups",
    description: "Lists accounts with their joined date, project counts, approved hours, furthest stage, Hackatime link and whether identity is complete (a yes/no, never the identity itself). Read only.",
    minRole: "admin",
    input: {
      q: querySchema,
      sort: z.enum(Object.keys(SIGNUP_SORTS)).default("joined"),
      dir: z.enum(["asc", "desc"]).default("desc"),
      source: z.enum(Object.keys(SIGNUP_FILTERS.source)).optional(),
      project: z.enum(["yes", "no"]).optional().describe("has at least one project"),
      approved: z.enum(["yes", "no"]).optional().describe("has approved hours"),
      hackatime: z.enum(["yes", "no"]).optional().describe("has connected Hackatime"),
      identity: z.enum(["yes", "no"]).optional().describe("identity is complete"),
      offset: offsetSchema,
    },
    run: (_actor, a) =>
      listSignups({
        q: a.q ?? "",
        sort: a.sort,
        dir: a.dir,
        filters: { source: a.source ?? "", project: a.project ?? "", approved: a.approved ?? "", hackatime: a.hackatime ?? "", identity: a.identity ?? "" },
        offset: a.offset ?? 0,
      }),
  }),
  readTool({
    name: "search_users",
    makerText: true,
    title: "Search users",
    description: "Finds users by name or Slack ID with project count, referral count and shell balance (approved, spent, available). Read only.",
    minRole: "admin",
    input: { q: querySchema, sort: z.enum(["joined", "available", "approved", "projects", "referrals"]).default("joined"), offset: offsetSchema },
    run: (_actor, a) => adminStore.listUsers({ q: a.q ?? "", sort: a.sort, offset: a.offset }),
  }),
  readTool({
    name: "get_user",
    title: "Get a user",
    description: "One user: balance, referral code and who referred them, people they referred, all projects, all orders and the admin activity about them. No legal name, email, phone, address or birthday. Read only.",
    minRole: "admin",
    input: { slackId: slackIdSchema },
    makerText: true,
    target: (a) => `user:${a.slackId}`,
    userOf: (a) => a.slackId,
    run: (_actor, a) => adminStore.userDetail(a.slackId),
    output: userDetailOutput,
  }),
  readTool({
    name: "list_projects",
    makerText: true,
    title: "List projects",
    description: "Lists projects, newest activity first (oldest first when status is submitted), filterable by status and search text. Read only.",
    minRole: "admin",
    input: { status: z.enum(PROJECT_STATUSES).optional(), q: querySchema, offset: offsetSchema },
    run: (_actor, a) => adminStore.listProjects({ status: a.status ?? "", q: a.q ?? "", offset: a.offset }),
  }),
  readTool({
    name: "list_orders",
    makerText: true,
    title: "List orders",
    description: "Lists shop orders, oldest first when status is pending, filterable by status and search text (prize, name, Slack ID or order id). Read only.",
    minRole: "admin",
    input: { status: z.enum(ORDER_STATUSES).optional(), q: querySchema, offset: offsetSchema },
    run: (_actor, a) => adminStore.listOrders({ status: a.status ?? "", q: a.q ?? "", offset: a.offset }),
  }),
  readTool({
    name: "get_order",
    makerText: true,
    title: "Get an order",
    description: "One order with the buyer's balance, their other orders and the admin activity on the order. No shipping address; use get_order_fulfilment for that. Read only.",
    minRole: "admin",
    input: { id: idSchema.describe("order id") },
    target: (a) => `order:${a.id}`,
    run: (_actor, a) => adminStore.orderDetail(a.id),
    output: orderDetailOutput,
  }),
  readTool({
    name: "get_order_fulfilment",
    sensitive: true,
    title: "Get fulfilment details for one order (personal data)",
    description:
      "PERSONAL DATA. Takes only an order id and returns the buyer's first, last and legal name, email, phone, shipping address, verification status and age in years (never a birthday) so the order can be shipped. This is the only tool that returns identity data and it needs the tty:sensitive scope; every call is recorded in the activity log with your name before it runs. Call it only when you are about to fulfil that order, and don't repeat the details in summaries.",
    minRole: "admin",
    input: { id: idSchema.describe("order id") },
    target: (a) => `order:${a.id}`,
    run: async (_actor, a) => {
      const detail = await adminStore.orderDetail(a.id);
      return { order: detail.order, fulfilment: await shippingDetails(detail.user.slackId, a.id) };
    },
    output: shippingOutput,
  }),
  writeTool({
    name: "decide_order",
    title: "Fulfil, reject or reopen an order",
    description:
      "Changes an order's status: fulfil (pending to fulfilled), reject (pending or fulfilled to rejected, refunds the shells), reopen (fulfilled, rejected or cancelled back to pending, which charges the shells again and fails if the buyer can't afford it). Checks the buyer's balance and logs the change. Users cancel their own orders; admins can't set cancelled.",
    minRole: "admin",
    input: { id: idSchema.describe("order id"), action: ORDER_ACTION, note: z.string().max(4000).optional().describe("optional note kept in the activity log") },
    target: (a) => `order:${a.id}`,
    run: (actor, a) => adminStore.decideOrder(actor, a.id, a.action, { note: note(a.note) }),
    output: (result) => ({ order: orderOutput(result.order), balance: result.balance, dm: result.dm ? pick(result.dm, ["status", "detail"]) : null }),
  }),
  readTool({
    name: "get_shop_rates",
    title: "Get shell earn rates",
    description: "The shells a maker earns per approved hour: the base rate and the allowed range. Projects lock in the rate when they ship. Events are challenges, see list_challenges. Read only.",
    minRole: "admin",
    input: {},
    run: () => shopSettings(),
  }),
  writeTool({
    name: "set_shop_rates",
    title: "Set shell earn rate",
    description:
      "Sets the earn rate, in shells per approved hour. baseRate is required (1 to 50, at most 2 decimals). There is no event rate, run an event as a challenge. Applies to projects shipped from now on, projects already shipped keep the rate they locked in.",
    minRole: "admin",
    input: {
      baseRate: z.number(),
    },
    target: () => "shop:rates",
    run: (actor, a) => saveShopSettings(actor, a),
  }),
  readTool({
    name: "list_unified_pushes",
    title: "List unified pushes",
    description: "Status of the push of approved projects to the unified YSWS database: config, and each project's state, attempts and last error. The pushed record itself (which contains personal data) is left out. Read only.",
    minRole: "admin",
    input: {},
    run: unifiedWithoutPayload,
  }),
  writeTool({
    name: "retry_unified_push",
    title: "Retry a unified push",
    description: "Requeues a failed push for one approved project so the worker sends it again. Fails if the project has nothing to retry or a push is running.",
    minRole: "admin",
    input: { id: idSchema.describe("project id") },
    target: (a) => `project:${a.id}`,
    run: async (_actor, a) => {
      const push = await retryUnifiedPush(a.id);
      if (!push) throw new StoreError(409, "nothing to retry: that project has no queued push, or a push is running");
      const { payload, ...rest } = push;
      return { push: rest };
    },
  }),
  readTool({
    name: "list_thesis_failed_ships",
    makerText: true,
    title: "List ships that failed to reach Thesis",
    description: "Projects whose ship to Thesis ended failed (the worker gave up or the payload was refused): project, attempts, last error and when. Makers see these as not sent yet. Read only.",
    minRole: "admin",
    input: { offset: offsetSchema },
    run: async (_actor, a) => {
      const { rows, total } = await listFailedThesisShips({ limit: 50, offset: a.offset ?? 0 });
      return { total, ships: rows.map((r) => ({ projectId: String(r.project_id), projectName: r.project_name, attempts: r.attempts, lastError: r.last_error, updatedAt: r.updated_at })) };
    },
  }),
  writeTool({
    name: "retry_thesis_ship",
    title: "Retry a ship to Thesis",
    description: "Requeues a failed ship for one project so the worker sends it to Thesis again. Safe to repeat: a ship that is already pending, sending or sent is left as it is and the current status is returned.",
    minRole: "admin",
    input: { id: idSchema.describe("project id") },
    target: (a) => `project:${a.id}`,
    run: async (_actor, a) => {
      if (!(await thesisShipFor(a.id))) throw new StoreError(404, "that project has no queued ship");
      const requeued = Boolean(await retryThesisShip(a.id));
      const ship = await thesisShipFor(a.id);
      return { requeued, status: ship.status, attempts: ship.attempts };
    },
  }),
  readTool({
    name: "list_hours_holds",
    title: "Approvals held above tracked hours",
    description: "Thesis approvals held because the approved hours were above what the project tracked or declared, and not yet released. Read only.",
    minRole: "admin",
    input: { offset: offsetSchema },
    run: async (_actor, a) => {
      const { holds, total } = await listHoursHolds({ limit: 50, offset: a.offset ?? 0 });
      return { total, holds };
    },
  }),
  writeTool({
    name: "release_hours_hold",
    title: "Release an hours hold",
    description: "Lets a held Thesis approval apply the next time Thesis resends it (its reconciler resends up to three times over about 10 hours; after that, replay the failed delivery from Thesis), skipping the tracked-hours cap for that one decision. Needs a reason of 10 to 500 characters. Safe to repeat. A ban hold is never released by this.",
    minRole: "admin",
    input: { id: idSchema.describe("project id"), reason: z.string().min(10).max(500) },
    target: (a) => `project:${a.id}`,
    run: (actor, a) => releaseHoursHold({ ...actor, via: "mcp" }, a.id, a.reason),
  }),
  readTool({
    name: "get_referrals",
    makerText: true,
    title: "Referrals leaderboard or one referrer",
    description: "Without a referrer: the referral leaderboard with totals, active referrals (2+ approved hours) and flagged accounts. With a referrer's Slack ID: everyone that person referred with their progress. Read only.",
    minRole: "admin",
    input: { referrer: slackIdSchema.optional(), flagged: z.boolean().optional(), q: querySchema, offset: offsetSchema },
    target: (a) => (a.referrer ? `user:${a.referrer}` : "referrals"),
    run: (_actor, a) => (a.referrer ? referrerDetail(a.referrer) : referralOverview({ flagged: a.flagged === true, q: a.q ?? "", offset: a.offset ?? 0 })),
  }),
  readTool({
    name: "get_activity_log",
    makerText: true,
    title: "Activity log",
    description: "The admin activity log (reviews, orders, rates, team changes and every MCP tool call), newest first, optionally for one project or order.",
    minRole: "admin",
    input: { target: z.string().regex(/^(project|order):\d{1,18}$/).optional().describe("project:ID or order:ID"), offset: offsetSchema },
    run: (_actor, a) => adminStore.activity({ offset: a.offset, target: a.target ?? "" }),
  }),
  readTool({
    name: "get_system_status",
    title: "System status",
    description: "The environment doctor: which configuration variables are set, missing or invalid (names only, never values), and database connectivity. Read only.",
    minRole: "admin",
    input: {},
    run: () => envReport(),
  }),
  readTool({
    name: "list_team",
    title: "List roles",
    description: "Everyone with an admin or reviewer role, who granted it and whether they are an owner from ADMIN_SLACK_IDS. Read only.",
    minRole: "admin",
    input: {},
    run: () => team(),
  }),
  writeTool({
    name: "grant_role",
    title: "Grant or change a role",
    description: "Gives a Slack user the admin or reviewer role, or changes it. You can't change your own role, owners from ADMIN_SLACK_IDS can't be changed, banned users can't hold a role, and there must always be an admin. Takes effect immediately, including for their MCP tokens.",
    minRole: "admin",
    input: { slackId: slackIdSchema, role: z.enum(["admin", "reviewer"]) },
    target: (a) => `user:${a.slackId}`,
    userOf: (a) => a.slackId,
    run: (actor, a) => grantRole(actor, a),
  }),
  writeTool({
    name: "revoke_role",
    title: "Remove a role",
    description: "Removes a person's admin or reviewer role. Same rules as grant_role: not yourself, not owners, never the last admin. Their MCP tokens stop working immediately.",
    minRole: "admin",
    input: { slackId: slackIdSchema },
    target: (a) => `user:${a.slackId}`,
    userOf: (a) => a.slackId,
    run: (actor, a) => removeRole(actor, a),
  }),
  readTool({
    name: "list_mcp_tokens",
    title: "List MCP tokens",
    description: "Personal API tokens and OAuth connections for the admin MCP from the last 90 days: owner, name, scopes, expiry, last use and whether still active. Never returns token values. Read only.",
    minRole: "admin",
    input: {},
    run: async () => ({ tokens: await listTokens({ all: true }) }),
  }),
  writeTool({
    name: "revoke_mcp_token",
    title: "Revoke an MCP token",
    description: "Revokes one personal API token or OAuth connection (the whole refresh family) by id, for anyone. It stops working immediately.",
    minRole: "admin",
    input: { id: idSchema.describe("token id from list_mcp_tokens") },
    target: (a) => `mcp-token:${a.id}`,
    run: async (_actor, a) => ({ revoked: await revokeToken(a.id, { any: true }) }),
  }),
];

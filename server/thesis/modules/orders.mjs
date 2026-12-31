import { adminStore } from "../../admin-store.mjs";
import { StoreError } from "../../app-store.mjs";
import { openFulfilment } from "../../sealed.mjs";
import { openShippingAddress } from "../../shipping-details.mjs";
import { choice, conflict, flag, integer, invalid, notFound, text } from "../fields.mjs";
import { grantCsv, grantIssues, groupGrants } from "../grant-export.mjs";
import { loadWindow } from "../order-window.mjs";
import { stringList } from "../spec.mjs";
import { readPii, readPiiBatch } from "../pii.mjs";
import { activityEntry, balanceParts, iso, orderExtras, orderSummary, pageBody, person } from "../shape.mjs";

export const meta = { orders: { actionOrder: ["list", "get", "fulfil", "reject", "cancel", "reopen", "fulfilment", "fulfil_bulk", "window", "grants_export"] } };

const STATUSES = ["pending", "fulfilled", "rejected", "cancelled", "refunded"];
const MAX_BULK = 100;
const NOTE_MAX = 2000;

const idParam = (ctx) => {
  if (!/^[1-9]\d{0,17}$/.test(ctx.params.id)) throw notFound("No such order.");
  return ctx.params.id;
};

const fromRow = (r) => ({
  id: String(r.id),
  prize: r.prize,
  prizeName: r.prize_name,
  quantity: r.quantity,
  shells: Number(r.hours),
  valueCents: r.value_cents ?? null,
  status: r.status,
  statusNote: r.status_note ?? "",
  hasFulfilmentNote: Boolean(r.fulfilment_sealed),
  createdAt: r.created_at,
  user: { slackId: r.slack_id, name: r.user_name },
});

async function summaries(rows) {
  const extras = await orderExtras(await adminStore.db(), rows.map((r) => String(r.id)));
  return rows.map((r) => orderSummary(fromRow(r), extras.get(String(r.id))));
}

async function list(ctx) {
  if (ctx.query.status === "refunded") return pageBody([], { ...ctx.page, total: 0 });
  const orders = [];
  let total = 0;
  for (let offset = ctx.page.offset; orders.length < ctx.page.limit; offset += 50) {
    const found = await adminStore.listOrders({
      status: ctx.query.status,
      q: ctx.query.q,
      offset,
      prize: ctx.query.item,
      category: ctx.query.category,
      region: ctx.query.region,
      minAgeDays: ctx.query.min_age_days,
    });
    total = found.total;
    orders.push(...found.orders);
    if (found.orders.length < 50) break;
  }
  const data = orders.slice(0, ctx.page.limit);
  const extras = await orderExtras(await adminStore.db(), data.map((o) => o.id));
  return pageBody(data.map((o) => orderSummary(o, extras.get(o.id))), { ...ctx.page, total });
}

async function orderRow(id) {
  const { rows } = await (await adminStore.db()).query("SELECT o.*, s.name AS user_name FROM orders o LEFT JOIN rsvps s ON s.slack_id = o.slack_id WHERE o.id = $1", [id]);
  if (!rows[0]) throw notFound("No such order.");
  return rows[0];
}

const countryMismatch = (shipCountry, pii) => {
  const current = pii.address?.country;
  return Boolean(shipCountry) && Boolean(current) && current.trim().toLowerCase() !== shipCountry.trim().toLowerCase();
};

function orderRecipient(row, recipient) {
  const address = openShippingAddress(row);
  if (!address) return recipient;

  return {
    ...recipient,
    name: `${address.firstName} ${address.lastName}`,
    preferred_name: address.firstName,
    phone: address.phone || null,
    address: {
      line1: address.addressLine1,
      line2: address.addressLine2 || null,
      city: address.city,
      state: address.state,
      postal_code: address.postalCode,
      country: address.country,
    },
  };
}

async function detail(ctx, id) {
  const db = await adminStore.db();
  const row = await orderRow(id);
  const [others, activity, balance, extras] = await Promise.all([
    db.query("SELECT o.*, s.name AS user_name FROM orders o LEFT JOIN rsvps s ON s.slack_id = o.slack_id WHERE o.slack_id = $1 AND o.id <> $2 ORDER BY o.created_at DESC LIMIT 20", [row.slack_id, id]),
    db.query("SELECT l.*, s.name AS user_name, a.name AS actor_display FROM admin_log l LEFT JOIN rsvps s ON s.slack_id = l.user_slack_id LEFT JOIN rsvps a ON a.slack_id = l.actor_slack_id WHERE l.target = $1 ORDER BY l.at DESC, l.id DESC LIMIT 50", [`order:${id}`]),
    balanceParts(db, row.slack_id),
    orderExtras(db, [id]),
  ]);
  const extra = extras.get(id);
  const order = {
    ...orderSummary(fromRow(row), extra),
    ship_country: row.ship_country ?? null,
    history: activity.rows.map((r) => ({ at: iso(r.at), kind: r.action, detail: typeof r.details?.note === "string" ? r.details.note : "" })).reverse(),
  };
  const user = { ...person(row.slack_id, row.user_name), balance };
  if (ctx.pii) {
    user.pii = await readPii(ctx, row.slack_id, `order:${id}`, "order");
    order.country_mismatch = countryMismatch(row.ship_country, user.pii);
  }
  return {
    order,
    user,
    other_orders: await summaries(others.rows),
    activity: activity.rows.map((r) =>
      activityEntry({ id: String(r.id), actor: { slackId: r.actor_slack_id, name: r.actor_display }, action: r.action, target: r.target, user: r.user_slack_id ? { slackId: r.user_slack_id, name: r.user_name } : null, details: r.details, at: r.at }),
    ),
  };
}

async function act(ctx, action, options = {}) {
  const id = idParam(ctx);
  const row = await orderRow(id);
  await adminStore.decideOrder(ctx.actor, id, action, { ...options, appUrl: process.env.APP_URL || "" });
  ctx.audit = { target: `order:${id}`, user: row.slack_id, details: options.note ? { reason: options.note } : {} };
  return { order: (await summaries([await orderRow(id)]))[0] };
}

// one decideOrder per order, so each keeps its own log entry and maker DM; an order that moved on is skipped
async function bulkFulfil(ctx) {
  const ids = [...new Set(ctx.body.ids)];
  if (!ids.length) throw invalid("Send 1 to 100 order ids.", "ids");
  const fulfilled = [];
  const skipped = [];
  for (const id of ids) {
    if (!/^[1-9]\d{0,17}$/.test(id)) {
      skipped.push({ id, reason: "No such order." });
      continue;
    }
    try {
      await adminStore.decideOrder(ctx.actor, id, "fulfil", { note: ctx.body.note ?? "", appUrl: process.env.APP_URL || "" });
      fulfilled.push(id);
    } catch (err) {
      if (!(err instanceof StoreError)) throw err;
      skipped.push({ id, reason: err.status === 404 ? "No such order." : "Not pending, or your own order." });
    }
  }
  ctx.audit = { target: "order:bulk", details: { fulfilled: fulfilled.length, skipped: skipped.length } };
  return { fulfilled, skipped };
}

// pending orders for prizes that are not physical go out as HCB card grants, never the admin's own
async function exportGrants(ctx) {
  if (ctx.body.ids && !ctx.body.ids.length) throw invalid("Send 1 to 100 order ids.", "ids");
  const asked = ctx.body.ids ? [...new Set(ctx.body.ids)] : null;
  const ids = asked ? asked.filter((id) => /^[1-9]\d{0,17}$/.test(id)) : null;
  const db = await adminStore.db();
  const { rows } = await db.query(
    `SELECT o.id, o.slack_id, o.prize_name, o.quantity, o.value_cents, p.per_kind, p.per_dollars FROM orders o JOIN prizes p ON p.slug = o.prize
      WHERE o.status = 'pending' AND NOT p.physical AND o.slack_id <> $1 AND ($2::text[] IS NULL OR o.id::text = ANY($2::text[]))
      ORDER BY o.created_at, o.id LIMIT ${MAX_BULK}`,
    [ctx.actor.slackId, ids],
  );
  const skipped = [];
  if (asked) {
    const picked = new Set(rows.map((r) => String(r.id)));
    const left = ids.filter((id) => !picked.has(id));
    const known = left.length
      ? new Map((await db.query("SELECT o.id, o.status, o.slack_id, coalesce(p.physical, true) AS physical FROM orders o LEFT JOIN prizes p ON p.slug = o.prize WHERE o.id::text = ANY($1::text[])", [left])).rows.map((r) => [String(r.id), r]))
      : new Map();
    for (const id of asked) {
      if (picked.has(id)) continue;
      const found = known.get(id);
      let reason = "no such order";
      if (found) {
        if (found.slack_id === ctx.actor.slackId) reason = "your own order";
        else if (found.status !== "pending") reason = `not pending (${found.status})`;
        else if (found.physical) reason = "not a card-grant prize";
        else reason = "over the 100 order limit";
      }
      skipped.push({ id, reason });
    }
  }
  const early = grantIssues(groupGrants(rows.map((r) => ({ id: String(r.id), email: "check@example.com", prizeName: r.prize_name, quantity: r.quantity, valueCents: r.value_cents, perKind: r.per_kind, perDollars: r.per_dollars }))));
  if (early.length) throw conflict(`Can't export card grants: ${early.length} row${early.length === 1 ? "" : "s"} need attention. ${early.join(" ")}`);
  const people = await readPiiBatch(ctx, rows.map((r) => r.slack_id), "grants:export", "grant export", rows.length);
  let candidates = rows.map((r) => ({ id: String(r.id), email: people.get(r.slack_id)?.email, slackId: r.slack_id, prizeName: r.prize_name, quantity: r.quantity, valueCents: r.value_cents, perKind: r.per_kind, perDollars: r.per_dollars }));
  const issues = grantIssues(groupGrants(candidates));
  if (issues.length) throw conflict(`Can't export card grants: ${issues.length} row${issues.length === 1 ? "" : "s"} need attention. ${issues.join(" ")}`);
  if (ctx.body.mark_fulfilled) {
    const done = await adminStore.fulfilOrders(ctx.actor, candidates.map((c) => c.id), { note: "sent as an HCB card grant", appUrl: process.env.APP_URL || "" });
    const fulfilled = new Set(done.fulfilled);
    candidates = candidates.filter((c) => fulfilled.has(c.id));
    skipped.push(...done.skipped);
  }
  const grants = groupGrants(candidates);
  const orders = grants.flatMap((g) => g.orderIds);
  ctx.audit = { target: "grants:export", details: { exported: orders.length, marked: ctx.body.mark_fulfilled ? orders.length : 0, skipped: skipped.length ? skipped : undefined } };
  return { csv: grantCsv(grants), orders };
}

export default [
  {
    method: "GET",
    pattern: "/orders",
    module: "orders",
    action: "list",
    list: true,
    query: {
      status: choice(STATUSES, { required: false }),
      q: text({ max: 100, required: false }),
      item: text({ max: 60, required: false }),
      category: text({ max: 100, required: false }),
      region: text({ max: 32, required: false }),
      min_age_days: integer({ min: 0, max: 3650, required: false }),
    },
    handler: list,
  },
  {
    method: "GET",
    pattern: "/orders/window",
    module: "orders",
    action: "window",
    query: { weeks: integer({ min: 4, max: 52, required: false, fallback: 12 }), target_days: integer({ min: 1, max: 365, required: false, fallback: 14 }) },
    handler: async (ctx) => loadWindow(await adminStore.db(), { weeks: ctx.query.weeks, targetDays: ctx.query.target_days }),
  },
  {
    method: "POST",
    pattern: "/orders/fulfil",
    module: "orders",
    action: "fulfil_bulk",
    body: { ids: stringList({ max: MAX_BULK }), note: text({ max: 1000, required: false }) },
    handler: bulkFulfil,
  },
  { method: "GET", pattern: "/orders/:id", module: "orders", action: "get", handler: (ctx) => detail(ctx, idParam(ctx)) },
  {
    method: "POST",
    pattern: "/orders/:id/fulfil",
    module: "orders",
    action: "fulfil",
    body: { note: text({ max: 1000, required: false }), fulfilment_note: text({ max: NOTE_MAX, required: false }) },
    handler: (ctx) => act(ctx, "fulfil", { note: ctx.body.note, ...(ctx.body.fulfilment_note !== undefined && { fulfilmentNote: ctx.body.fulfilment_note }) }),
  },
  { method: "POST", pattern: "/orders/:id/reject", module: "orders", action: "reject", body: { reason: text({ min: 1, max: 1000 }) }, handler: (ctx) => act(ctx, "reject", { note: ctx.body.reason }) },
  { method: "POST", pattern: "/orders/:id/cancel", module: "orders", action: "cancel", body: { reason: text({ max: 1000, required: false }) }, handler: (ctx) => act(ctx, "cancel", { note: ctx.body.reason }) },
  { method: "POST", pattern: "/orders/:id/reopen", module: "orders", action: "reopen", body: {}, handler: (ctx) => act(ctx, "reopen") },
  {
    method: "GET",
    pattern: "/orders/:id/fulfilment",
    module: "orders",
    action: "fulfilment",
    superadmin: true,
    needsPii: true,
    async handler(ctx) {
      const id = idParam(ctx);
      const row = await orderRow(id);
      const recipient = orderRecipient(row, await readPii(ctx, row.slack_id, `order:${id}`, "fulfilment"));
      return { order_id: id, fulfilment_note: openFulfilment(row) ?? "", recipient };
    },
  },
  {
    method: "POST",
    pattern: "/grants/export",
    module: "orders",
    action: "grants_export",
    superadmin: true,
    needsPii: true,
    sealedReplay: ["csv"],
    body: { mark_fulfilled: flag(), ids: stringList({ max: MAX_BULK, required: false }) },
    handler: exportGrants,
  },
  {
    method: "PUT",
    pattern: "/orders/:id/fulfilment",
    module: "orders",
    action: "fulfilment",
    superadmin: true,
    body: { fulfilment_note: text({ max: NOTE_MAX, min: 0 }) },
    async handler(ctx) {
      const id = idParam(ctx);
      await adminStore.setFulfilmentNote(ctx.actor, id, ctx.body.fulfilment_note);
      const row = await orderRow(id);
      ctx.audit = { target: `order:${id}`, user: row.slack_id, details: { fulfilmentNote: ctx.body.fulfilment_note ? "set" : "cleared" } };
      return { order: (await summaries([row]))[0] };
    },
  },
];

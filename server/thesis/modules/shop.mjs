import { REGIONS } from "../../../src/lib/regions.mjs";
import { saveShopSettings, shopSettings } from "../../shop-settings.mjs";
import { StoreError } from "../../app-store.mjs";
import { archivePrize, createPrize, getAdminPrize, reorderPrizes, setPrizeImage, setPrizeRegions, setRegionPrices, updatePrize } from "../../admin-prizes.mjs";
import { listPrizes } from "../../prize-store.mjs";
import { ApiError, choice, flag, integer, invalid, notFound, text } from "../fields.mjs";
import { boolean, defined, objectList, optionalNullableInt, shellAmount, stringList, toCents } from "../spec.mjs";
import { iso, pageBody, shells } from "../shape.mjs";

export const meta = { shop: { actionOrder: ["list", "get", "create", "update", "archive", "regions", "reorder", "settings", "prices", "image", "categories"] } };

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const PER_KINDS = ["none", "dollar", "month"];

const slugParam = (ctx) => {
  const id = ctx.params.id;
  if (id.length > 60 || !SLUG.test(id)) throw notFound("No such item.");
  return id;
};

const unitPrice = (cents) => shells(Math.max(0.01, cents / 100));

function itemShape(prize) {
  const regions = Object.entries(prize.regions)
    .filter(([, entry]) => entry.available === false || entry.priceCents !== null)
    .map(([region, entry]) => ({ region, available: entry.available, price: entry.priceCents === null ? null : unitPrice(entry.priceCents) }));
  return {
    id: prize.slug,
    slug: prize.slug,
    name: prize.name,
    description: prize.description,
    image_url: prize.imageUrl || null,
    category: prize.category,
    price: unitPrice(prize.valueCents),
    value_cents: prize.valueCents,
    cost_cents: null,
    regions,
    stock: null,
    max_per_order: prize.maxQuantity,
    person_limit: prize.personLimit,
    physical: prize.physical,
    active: prize.active,
    pinned: prize.pinned,
    sort: prize.sortOrder,
    extra: { per: prize.per, per_kind: prize.perKind, per_dollars: prize.perDollars, external_url: prize.externalUrl },
    created_at: iso(prize.createdAt),
    updated_at: iso(prize.updatedAt),
  };
}

const itemFields = (create) => ({
  ...(create && { slug: text({ min: 1, max: 60, required: false }) }),
  name: text({ min: 1, max: 80, required: create }),
  description: text({ max: 500, required: false }),
  image_url: text({ max: 500, required: false }),
  external_url: text({ max: 500, required: false, nullable: true }),
  category: text({ min: 1, max: 24, required: create }),
  price: shellAmount({ required: false }),
  value_cents: integer({ min: 1, max: 10_000_000, required: false }),
  max_per_order: integer({ min: 1, max: 100, required: false }),
  person_limit: optionalNullableInt({ max: 1000 }),
  physical: boolean(),
  active: boolean(),
  pinned: boolean(),
  sort: integer({ min: 0, max: 1_000_000, required: false }),
  per_kind: choice(PER_KINDS, { required: false }),
  per_dollars: optionalNullableInt({ max: 100_000 }),
});

function storeBody(body) {
  if (body.price !== undefined && body.value_cents !== undefined && toCents(body.price) !== body.value_cents) throw invalid("price and value_cents disagree, send one of them.", "price");
  return defined({
    slug: body.slug,
    name: body.name,
    description: body.description,
    imageUrl: body.image_url,
    externalUrl: body.external_url,
    category: body.category,
    valueCents: body.value_cents ?? (body.price === undefined ? undefined : toCents(body.price)),
    maxQuantity: body.max_per_order,
    personLimit: body.person_limit,
    physical: body.physical,
    active: body.active,
    pinned: body.pinned,
    sortOrder: body.sort,
    perKind: body.per_kind,
    perDollars: body.per_dollars,
  });
}

function respondItem(ctx, slug, prize, details = {}) {
  ctx.audit = { target: `prize:${slug}`, details };
  return { item: itemShape(prize) };
}

async function list(ctx) {
  const { q, category, active } = ctx.query;
  const needle = q?.toLowerCase();
  const all = (await listPrizes({ includeInactive: true }))
    .filter((p) => (category === undefined || p.category === category) && (active === undefined || p.active === active))
    .filter((p) => !needle || p.name.toLowerCase().includes(needle) || p.slug.includes(needle));
  const page = all.slice(ctx.page.offset, ctx.page.offset + ctx.page.limit);
  return pageBody(page.map(itemShape), { ...ctx.page, total: all.length });
}

async function get(ctx) {
  const { prize, orders } = await getAdminPrize(slugParam(ctx));
  return { item: itemShape(prize), orders: { pending: orders.pending, units: orders.units } };
}

const regionEntries = objectList(
  (entry, where) => {
    const extra = Object.keys(entry).find((key) => !["region", "available", "price"].includes(key));
    if (extra) throw invalid(`Unknown field ${extra} in ${where}.`, "regions");
    if (typeof entry.region !== "string") throw invalid(`${where}.region must be a region code.`, "regions");
    if (entry.available !== undefined && typeof entry.available !== "boolean") throw invalid(`${where}.available must be true or false.`, "regions");
    const price = entry.price === undefined || entry.price === null ? null : shellAmount().parse(entry.price, "price");
    if (price !== null && toCents(price) < 1) throw invalid(`${where}.price must be at least 0.01 shells.`, "regions");
    return { region: entry.region, available: entry.available ?? true, priceCents: price === null ? null : toCents(price) };
  },
  { max: REGIONS.length },
);

async function putRegions(ctx) {
  const slug = slugParam(ctx);
  const given = new Map();
  for (const entry of ctx.body.regions) {
    if (given.has(entry.region)) throw invalid(`Region ${entry.region.slice(0, 20)} is listed twice.`, "regions");
    given.set(entry.region, { available: entry.available, priceCents: entry.priceCents });
  }
  const all = Object.fromEntries(REGIONS.map(({ code }) => [code, given.get(code) ?? { available: true, priceCents: null }]));
  for (const code of given.keys()) if (!Object.hasOwn(all, code)) throw invalid("Unknown region.", "regions");
  const { prize } = await setPrizeRegions(ctx.actor, slug, all);
  return respondItem(ctx, slug, prize, { regions: given.size });
}

const changeEntries = objectList(
  (entry, where) => {
    const extra = Object.keys(entry).find((key) => !["item_id", "region", "price"].includes(key));
    if (extra) throw invalid(`Unknown field ${extra} in ${where}.`, "changes");
    if (typeof entry.item_id !== "string") throw invalid(`${where}.item_id must be an item id.`, "changes");
    if (entry.region !== null && entry.region !== undefined && typeof entry.region !== "string") throw invalid(`${where}.region must be a region code or null.`, "changes");
    if (entry.price === undefined) throw invalid(`${where}.price is required.`, "changes");
    const price = entry.price === null ? null : shellAmount().parse(entry.price, "price");
    if (price !== null && toCents(price) < 1) throw invalid(`${where}.price must be at least 0.01 shells.`, "changes");
    return { slug: entry.item_id, region: entry.region ?? null, priceCents: price === null ? null : toCents(price) };
  },
  { max: 500 },
);

async function bulkPrices(ctx) {
  const { changes, dry_run: dryRun } = ctx.body;
  if (!changes.length) throw invalid("Send at least one change.", "changes");
  const prizes = new Map((await listPrizes({ includeInactive: true })).map((p) => [p.slug, p]));
  const seen = new Set();
  const plan = changes.map((change) => {
    const prize = prizes.get(change.slug);
    if (!prize) throw notFound("No such item in changes.");
    const key = `${change.slug}|${change.region ?? ""}`;
    if (seen.has(key)) throw invalid("Each item and region may appear once.", "changes");
    seen.add(key);
    if (change.region === null && change.priceCents === null) throw invalid("The base price cannot be cleared.", "changes");
    if (change.region !== null && !Object.hasOwn(prize.regions, change.region)) throw invalid("Unknown region.", "changes");
    const entry = change.region === null ? null : prize.regions[change.region];
    const beforeCents = change.region === null ? prize.valueCents : (entry.priceCents ?? prize.valueCents);
    const afterCents = change.priceCents ?? prize.valueCents;
    return { ...change, prize, entry, before: unitPrice(beforeCents), after: unitPrice(afterCents) };
  });
  const answer = plan.map((p) => ({ item_id: p.slug, region: p.region, before: p.before, after: p.after }));
  ctx.audit = { target: "shop:prices", details: { changes: plan.length, dryRun } };
  if (dryRun) return { changes: answer };
  const regionRows = plan.filter((p) => p.region !== null).map((p) => ({ slug: p.slug, regions: { [p.region]: { available: p.entry.available, priceCents: p.priceCents } } }));
  for (const p of plan.filter((q) => q.region === null)) await updatePrize(ctx.actor, p.slug, { valueCents: p.priceCents });
  if (regionRows.length) await setRegionPrices(ctx.actor, regionRows);
  return { changes: answer };
}

async function image(ctx) {
  const slug = slugParam(ctx);
  const { url, data, filename } = ctx.body;
  try {
    const { prize } = await setPrizeImage(ctx.actor, slug, defined({ url, data, filename }));
    return respondItem(ctx, slug, prize, { source: data === undefined ? "url" : "upload" });
  } catch (err) {
    if (err instanceof StoreError && err.status === 503) throw new ApiError(422, "unsupported", err.message);
    throw err;
  }
}

async function categories() {
  const grouped = new Map();
  for (const prize of await listPrizes({ includeInactive: true })) grouped.set(prize.category, (grouped.get(prize.category) ?? 0) + 1);
  return { data: [...grouped].map(([key, items]) => ({ key, label: key[0].toUpperCase() + key.slice(1), items })) };
}

const settingsShape = (current) => ({
  earn_rate: shells(current.rates.baseRate),
  per: "approved_hour",
  min: shells(current.limits.min),
  max: shells(current.limits.max),
});

export default [
  { method: "GET", pattern: "/shop/items", module: "shop", action: "list", list: true, query: { q: text({ max: 100, required: false }), category: text({ max: 24, required: false }), active: flag({ required: false }) }, handler: list },
  { method: "GET", pattern: "/shop/categories", module: "shop", action: "categories", handler: categories },
  { method: "GET", pattern: "/shop/items/:id", module: "shop", action: "get", handler: get },
  {
    method: "POST",
    pattern: "/shop/items",
    module: "shop",
    action: "create",
    body: itemFields(true),
    async handler(ctx) {
      const { prize } = await createPrize(ctx.actor, storeBody(ctx.body));
      return respondItem(ctx, prize.slug, prize, { name: prize.name });
    },
  },
  {
    method: "PATCH",
    pattern: "/shop/items/:id",
    module: "shop",
    action: "update",
    body: itemFields(false),
    async handler(ctx) {
      const slug = slugParam(ctx);
      if (ctx.body.slug !== undefined) throw invalid("The slug cannot change, orders refer to it.", "slug");
      const { prize } = await updatePrize(ctx.actor, slug, storeBody(ctx.body));
      return respondItem(ctx, slug, prize, { fields: Object.keys(ctx.body) });
    },
  },
  {
    method: "DELETE",
    pattern: "/shop/items/:id",
    module: "shop",
    action: "archive",
    async handler(ctx) {
      const slug = slugParam(ctx);
      const { prize } = await archivePrize(ctx.actor, slug);
      return respondItem(ctx, slug, prize);
    },
  },
  { method: "PUT", pattern: "/shop/items/:id/regions", module: "shop", action: "regions", body: { regions: regionEntries }, handler: putRegions },
  {
    method: "POST",
    pattern: "/shop/items/reorder",
    module: "shop",
    action: "reorder",
    body: { ids: stringList() },
    async handler(ctx) {
      const { prizes } = await reorderPrizes(ctx.actor, ctx.body.ids);
      ctx.audit = { target: "prize:order", details: { items: ctx.body.ids.length } };
      return { items: prizes.map(itemShape) };
    },
  },
  { method: "POST", pattern: "/shop/prices/bulk", module: "shop", action: "prices", body: { changes: changeEntries, dry_run: boolean({ required: false }) }, handler: bulkPrices },
  { method: "POST", pattern: "/shop/items/:id/image", module: "shop", action: "image", body: { url: text({ max: 500, required: false }), data: text({ max: 400_000, required: false }), filename: text({ max: 100, required: false }) }, handler: image },
  {
    method: "GET",
    pattern: "/shop/settings",
    module: "shop",
    action: "settings",
    superadmin: true,
    async handler() {
      return settingsShape(await shopSettings());
    },
  },
  {
    method: "PATCH",
    pattern: "/shop/settings",
    module: "shop",
    action: "settings",
    superadmin: true,
    body: { earn_rate: shellAmount({ required: true }) },
    async handler(ctx) {
      const current = await saveShopSettings(ctx.actor, { baseRate: Number(ctx.body.earn_rate) });
      ctx.audit = { target: "shop:rates", details: { earnRate: ctx.body.earn_rate } };
      return settingsShape(current);
    },
  },
];

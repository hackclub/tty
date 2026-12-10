import { REGIONS, isRegion } from "../src/lib/regions.mjs";
import { sanitize } from "../src/lib/chat-shared.mjs";
import { StoreError } from "./app-store.mjs";
import { adminStore } from "./admin-store.mjs";
import { CdnError, MAX_IMAGE_BYTES, cdnConfigured, importToCdn, isCdnImageUrl, safeFilename, sniffImage, uploadToCdn } from "./cdn.mjs";
import { createRateLimiter } from "./http.mjs";
import { getPrize, listPrizes, prizeDb } from "./prize-store.mjs";

export const PRIZE_LIMITS = { name: 80, description: 500, url: 500, maxQuantity: 100, personLimit: 1000, valueCents: 10_000_000 };
const PER_KINDS = ["none", "dollar", "month"];

class Invalid extends StoreError {
  constructor(message) {
    super(400, message);
  }
}

function text(value, max, label, { required = false } = {}) {
  const clean = sanitize(typeof value === "string" ? value : "").trim();
  if (required && !clean) throw new Invalid(`${label} is required`);
  if (clean.length > max) throw new Invalid(`${label} must be at most ${max} characters`);
  return clean;
}

function whole(value, label, { min, max }) {
  const n = typeof value === "string" && value.trim() ? Number(value) : value;
  if (!Number.isInteger(n) || n < min || n > max) throw new Invalid(`${label} must be a whole number from ${min} to ${max}`);
  return n;
}

function flag(value, label) {
  if (typeof value !== "boolean") throw new Invalid(`${label} must be true or false`);
  return value;
}

function webUrl(value, label) {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) return "";
  if (raw.length > PRIZE_LIMITS.url) throw new Invalid(`${label} must be at most ${PRIZE_LIMITS.url} characters`);
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Invalid(`${label} must be a full http(s) URL`);
  }
  if (!["http:", "https:"].includes(url.protocol)) throw new Invalid(`${label} must be an http(s) URL`);
  return url.href;
}

const IMAGE_HINT = "upload the image or paste a cdn.hackclub.com link";

export function imageUrl(value) {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) return "";
  if (raw.length > PRIZE_LIMITS.url) throw new Invalid(`image URL must be at most ${PRIZE_LIMITS.url} characters`);
  if (/^\/prizes\/[^\\\s/][^\\\s]*$/.test(raw) && !raw.includes("..")) return raw;
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Invalid(IMAGE_HINT);
  }
  if (!isCdnImageUrl(url.href)) throw new Invalid(IMAGE_HINT);
  return url.href;
}

export const slugFromName = (name) =>
  name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

function fields(body, { partial }) {
  const out = {};
  const has = (key) => !partial || key in body;
  if (has("name")) out.name = text(body.name, PRIZE_LIMITS.name, "name", { required: true });
  if (has("description")) out.description = text(body.description, PRIZE_LIMITS.description, "description");
  if (has("imageUrl")) out.imageUrl = imageUrl(body.imageUrl);
  if (has("externalUrl")) out.externalUrl = webUrl(body.externalUrl, "link") || null;
  if (has("category")) {
    const category = text(body.category, 24, "category", { required: true }).toLowerCase();
    if (!/^[a-z][a-z0-9-]*$/.test(category)) throw new Invalid("category must be lowercase letters, digits and dashes");
    out.category = category;
  }
  if (has("valueCents")) out.valueCents = whole(body.valueCents, "value in cents", { min: 1, max: PRIZE_LIMITS.valueCents });
  if (has("perKind")) {
    if (!PER_KINDS.includes(body.perKind)) throw new Invalid(`per-unit kind must be one of ${PER_KINDS.join(", ")}`);
    out.perKind = body.perKind;
  }
  if (has("maxQuantity")) out.maxQuantity = whole(body.maxQuantity, "max quantity", { min: 1, max: PRIZE_LIMITS.maxQuantity });
  if (has("personLimit")) out.personLimit = body.personLimit === null || body.personLimit === "" ? null : whole(body.personLimit, "per-person limit", { min: 1, max: PRIZE_LIMITS.personLimit });
  if (has("physical")) out.physical = flag(body.physical, "physical");
  if (has("active")) out.active = flag(body.active, "active");
  if (has("pinned")) out.pinned = flag(body.pinned, "pinned");
  if (has("sortOrder")) out.sortOrder = whole(body.sortOrder, "sort order", { min: 0, max: 1_000_000 });
  if ("perDollars" in body || out.perKind === "dollar") {
    out.perDollars = body.perDollars === null || body.perDollars === undefined || body.perDollars === "" ? null : whole(body.perDollars, "dollars per unit", { min: 1, max: 100_000 });
  }
  return out;
}

const COLUMNS = {
  name: "name",
  description: "description",
  imageUrl: "image_url",
  externalUrl: "external_url",
  category: "category",
  valueCents: "value_cents",
  perKind: "per_kind",
  perDollars: "per_dollars",
  maxQuantity: "max_quantity",
  personLimit: "person_limit",
  physical: "physical",
  active: "active",
  pinned: "pinned",
  sortOrder: "sort_order",
};

const view = (prize) => ({
  name: prize.name,
  description: prize.description,
  imageUrl: prize.imageUrl,
  externalUrl: prize.externalUrl,
  category: prize.category,
  valueCents: prize.valueCents,
  perKind: prize.perKind,
  perDollars: prize.perDollars,
  maxQuantity: prize.maxQuantity,
  personLimit: prize.personLimit,
  physical: prize.physical,
  active: prize.active,
  pinned: prize.pinned,
  sortOrder: prize.sortOrder,
});

const changed = (before, after) => {
  const a = view(before);
  const b = view(after);
  return Object.keys(a).filter((key) => a[key] !== b[key]);
};

function normalise(values) {
  if (values.perKind && values.perKind !== "dollar") values.perDollars = null;
  if (values.perKind === "dollar" && !values.perDollars) throw new Invalid("dollars per unit is required when the unit is a dollar amount");
  return values;
}

async function requirePrize(slug) {
  const prize = await getPrize(slug);
  if (!prize) throw new StoreError(404, "no such prize");
  return prize;
}

export const listRegions = () => REGIONS.map((region) => ({ ...region }));

export async function listAdminPrizes() {
  return { prizes: await listPrizes({ includeInactive: true }), regions: listRegions(), limits: PRIZE_LIMITS };
}

export async function getAdminPrize(slug) {
  const prize = await requirePrize(slug);
  const { rows } = await (await prizeDb()).query(
    `SELECT count(*)::int AS orders, coalesce(sum(quantity) FILTER (WHERE status IN ('pending', 'fulfilled')), 0)::int AS units,
       count(*) FILTER (WHERE status = 'pending')::int AS pending
     FROM orders WHERE prize = $1`,
    [prize.slug],
  );
  return { prize, orders: rows[0] };
}

export async function createPrize(admin, body) {
  const values = normalise({ perKind: "none", maxQuantity: 1, personLimit: null, physical: false, active: true, description: "", imageUrl: "", externalUrl: null, ...fields(body, { partial: true }) });
  for (const [key, label] of [["name", "name"], ["category", "category"], ["valueCents", "value in cents"]]) if (values[key] === undefined) throw new Invalid(`${label} is required`);
  if (!values.imageUrl) throw new Invalid("image URL is required");
  const slug = body.slug === undefined || body.slug === "" ? slugFromName(values.name) : String(body.slug);
  if (!slug || slug.length > 60 || !SLUG.test(slug)) throw new Invalid("slug must be lowercase letters and digits separated by dashes, at most 60 characters");
  const pool = await prizeDb();
  if (values.sortOrder === undefined) {
    const { rows } = await pool.query("SELECT coalesce(max(sort_order), 0) + 10 AS next FROM prizes");
    values.sortOrder = rows[0].next;
  }
  const keys = Object.keys(COLUMNS).filter((key) => key in values);
  try {
    await pool.query(
      `INSERT INTO prizes (slug, ${keys.map((key) => COLUMNS[key]).join(", ")}) VALUES ($1, ${keys.map((_, i) => `$${i + 2}`).join(", ")})`,
      [slug, ...keys.map((key) => values[key])],
    );
  } catch (err) {
    if (err?.code === "23505") throw new StoreError(409, `a prize with the slug ${slug} already exists`);
    throw err;
  }
  const prize = await requirePrize(slug);
  await adminStore.log(admin, "prize.create", `prize:${slug}`, null, { name: prize.name, valueCents: prize.valueCents });
  return { prize };
}

export async function updatePrize(admin, slug, body) {
  const before = await requirePrize(slug);
  if ("slug" in body && body.slug !== before.slug) throw new Invalid("the slug can't change, orders refer to it");
  const values = fields(body, { partial: true });
  if (values.perKind === "dollar" && !values.perDollars) values.perDollars = before.perDollars;
  if (values.perKind === undefined && "perDollars" in values && before.perKind !== "dollar") delete values.perDollars;
  normalise(values);
  if (values.imageUrl === "") throw new Invalid("image URL is required");
  const keys = Object.keys(COLUMNS).filter((key) => key in values);
  if (!keys.length) return { prize: before };
  await (await prizeDb()).query(`UPDATE prizes SET ${keys.map((key, i) => `${COLUMNS[key]} = $${i + 2}`).join(", ")}, updated_at = now() WHERE slug = $1`, [before.slug, ...keys.map((key) => values[key])]);
  const prize = await requirePrize(slug);
  const fieldsChanged = changed(before, prize);
  if (fieldsChanged.length) {
    await adminStore.log(admin, "prize.update", `prize:${slug}`, null, {
      fields: fieldsChanged,
      before: Object.fromEntries(fieldsChanged.map((key) => [key, view(before)[key]])),
      after: Object.fromEntries(fieldsChanged.map((key) => [key, view(prize)[key]])),
    });
  }
  return { prize };
}

export async function setPrizeActive(admin, slug, active) {
  if (typeof active !== "boolean") throw new Invalid("active must be true or false");
  const before = await requirePrize(slug);
  if (before.active === active) return { prize: before };
  await (await prizeDb()).query("UPDATE prizes SET active = $2, updated_at = now() WHERE slug = $1", [before.slug, active]);
  await adminStore.log(admin, active ? "prize.unarchive" : "prize.archive", `prize:${slug}`, null, { name: before.name });
  return { prize: await requirePrize(slug) };
}

export const archivePrize = (admin, slug) => setPrizeActive(admin, slug, false);
export const unarchivePrize = (admin, slug) => setPrizeActive(admin, slug, true);

export async function reorderPrizes(admin, slugs) {
  if (!Array.isArray(slugs) || slugs.some((slug) => typeof slug !== "string")) throw new Invalid("slugs must be a list of prize slugs");
  const current = await listPrizes({ includeInactive: true });
  const known = new Set(current.map((prize) => prize.slug));
  if (slugs.length !== known.size || new Set(slugs).size !== slugs.length || slugs.some((slug) => !known.has(slug))) {
    throw new Invalid("list every prize exactly once");
  }
  const pool = await prizeDb();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const [i, slug] of slugs.entries()) await client.query("UPDATE prizes SET sort_order = $2, updated_at = now() WHERE slug = $1", [slug, (i + 1) * 10]);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  await adminStore.log(admin, "prize.reorder", "prize:order", null, { slugs });
  return { prizes: await listPrizes({ includeInactive: true }) };
}

function regionEntry(code, value) {
  if (!isRegion(code)) throw new Invalid(`unknown region ${text(String(code), 20, "region")}`);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Invalid(`${code} needs { available, priceCents }`);
  const available = value.available === undefined ? true : flag(value.available, `${code} available`);
  const priceCents = value.priceCents === null || value.priceCents === undefined || value.priceCents === "" ? null : whole(value.priceCents, `${code} price in cents`, { min: 1, max: PRIZE_LIMITS.valueCents });
  return { available, priceCents };
}

function regionEntries(regions) {
  if (!regions || typeof regions !== "object" || Array.isArray(regions) || !Object.keys(regions).length) throw new Invalid("regions must map region codes to { available, priceCents }");
  return Object.entries(regions).map(([code, value]) => [code, regionEntry(code, value)]);
}

async function applyRegionBatch(admin, batch) {
  const prepared = [];
  for (const { slug, entries } of batch) prepared.push({ slug, entries, before: await requirePrize(slug) });
  const pool = await prizeDb();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const { before, entries } of prepared) {
      for (const [code, { available, priceCents }] of entries) {
        if (available && priceCents === null) await client.query("DELETE FROM prize_regions WHERE prize_id = $1 AND region = $2", [before.id, code]);
        else {
          await client.query(
            `INSERT INTO prize_regions (prize_id, region, available, price_cents) VALUES ($1, $2, $3, $4)
             ON CONFLICT (prize_id, region) DO UPDATE SET available = EXCLUDED.available, price_cents = EXCLUDED.price_cents`,
            [before.id, code, available, priceCents],
          );
        }
      }
      await client.query("UPDATE prizes SET updated_at = now() WHERE id = $1", [before.id]);
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  const results = [];
  for (const { slug, entries, before } of prepared) {
    const prize = await requirePrize(slug);
    await adminStore.log(admin, "prize.regions", `prize:${slug}`, null, {
      before: Object.fromEntries(entries.map(([code]) => [code, before.regions[code]])),
      after: Object.fromEntries(entries.map(([code]) => [code, prize.regions[code]])),
    });
    results.push({ prize });
  }
  return results;
}

export async function setPrizeRegions(admin, slug, regions) {
  const [result] = await applyRegionBatch(admin, [{ slug, entries: regionEntries(regions) }]);
  return result;
}

const MAX_REGION_ROWS = 500;

export async function setRegionPrices(admin, rows) {
  if (!Array.isArray(rows) || !rows.length || rows.length > MAX_REGION_ROWS) throw new Invalid(`give 1 to ${MAX_REGION_ROWS} rows`);
  const bySlug = new Map();
  for (const row of rows) {
    if (!row || typeof row !== "object" || typeof row.slug !== "string") throw new Invalid("every row needs a slug");
    const slug = row.slug;
    const list = bySlug.get(slug) ?? new Map();
    const add = (code, value) => list.set(code, regionEntry(code, value));
    if (row.regions !== undefined) {
      for (const [code, entry] of regionEntries(row.regions)) list.set(code, entry);
    } else {
      const price = row.priceUsd;
      let priceCents = null;
      if (price !== null && price !== undefined) {
        const cents = typeof price === "number" ? Math.round(price * 100) : NaN;
        if (!Number.isFinite(cents) || Math.abs(price * 100 - cents) > 1e-6) throw new Invalid(`${slug}: priceUsd must be a number with at most 2 decimals or null`);
        priceCents = cents;
      }
      add(row.region, { available: row.available === undefined ? true : row.available, priceCents });
    }
    bySlug.set(slug, list);
  }
  return applyRegionBatch(admin, [...bySlug].map(([slug, list]) => ({ slug, entries: [...list] })));
}

export const setPrizeRegion = (admin, slug, region, entry) => setPrizeRegions(admin, slug, { [region]: entry });

const imageLimit = createRateLimiter({ limit: 20, windowMs: 60_000 });
const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];

function readImageBody(req) {
  return new Promise((resolve, reject) => {
    const length = Number(req.headers["content-length"]);
    if (Number.isFinite(length) && length > MAX_IMAGE_BYTES) {
      req.resume();
      return reject(new StoreError(413, "the image is over 5 MB"));
    }
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_IMAGE_BYTES) {
        chunks.length = 0;
        reject(new StoreError(413, "the image is over 5 MB"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function cdnFailure(err) {
  if (err instanceof CdnError) throw new StoreError(err.status, err.message);
  throw err;
}

export async function uploadPrizeImage(admin, { bytes, contentType, filename }) {
  if (!cdnConfigured()) throw new StoreError(503, "image uploads aren't set up, HACKCLUB_CDN_API_KEY is missing");
  const claimed = String(contentType ?? "").split(";")[0].trim().toLowerCase();
  if (!IMAGE_TYPES.includes(claimed)) throw new Invalid("the image must be a png, jpeg, webp or gif");
  if (!bytes?.length) throw new Invalid("the image is empty");
  if (bytes.length > MAX_IMAGE_BYTES) throw new StoreError(413, "the image is over 5 MB");
  const actual = sniffImage(bytes);
  if (actual !== claimed) throw new Invalid("the file isn't a png, jpeg, webp or gif image");
  const name = safeFilename(filename, actual);
  let uploaded;
  try {
    uploaded = await uploadToCdn({ bytes, filename: name, contentType: actual });
  } catch (err) {
    cdnFailure(err);
  }
  await adminStore.log(admin, "prize.image_upload", "prize:image", null, { filename: name, bytes: bytes.length, url: uploaded.url });
  return { url: uploaded.url };
}

export async function uploadPrizeImageData(admin, { data, filename }) {
  if (typeof data !== "string" || !data) throw new Invalid("data must be a base64 image");
  const bytes = Buffer.from(data.replace(/^data:[^,]*,/, ""), "base64");
  const type = sniffImage(bytes);
  if (!type) throw new Invalid("the file isn't a png, jpeg, webp or gif image");
  return uploadPrizeImage(admin, { bytes, contentType: type, filename });
}

async function resolveImage(admin, { url, data, filename }) {
  if ((url === undefined) === (data === undefined)) throw new Invalid("give either url or data");
  if (data !== undefined) return (await uploadPrizeImageData(admin, { data, filename })).url;
  if (typeof url === "string" && (isCdnImageUrl(url.trim()) || /^\/prizes\//.test(url.trim()))) return imageUrl(url);
  return (await importPrizeImage(admin, url)).url;
}

export async function setPrizeImage(admin, slug, input) {
  await requirePrize(slug);
  const url = await resolveImage(admin, input);
  return updatePrize(admin, slug, { imageUrl: url });
}

export const uploadPrizeImageFrom = (admin, input) => resolveImage(admin, input).then((url) => ({ url }));

export async function importPrizeImage(admin, source) {
  if (!cdnConfigured()) throw new StoreError(503, "image uploads aren't set up, HACKCLUB_CDN_API_KEY is missing");
  let uploaded;
  try {
    uploaded = await importToCdn(source);
  } catch (err) {
    cdnFailure(err);
  }
  await adminStore.log(admin, "prize.image_upload", "prize:image", null, { source: String(source).slice(0, 200), url: uploaded.url });
  return { url: uploaded.url };
}

function slugParam(url) {
  const slug = url.searchParams.get("slug") ?? "";
  if (!slug || slug.length > 60 || !SLUG.test(slug)) throw new Invalid("missing or invalid slug");
  return slug;
}

export function adminPrizeRoutes({ adminEndpoint, readJson }) {
  return {
    "/api/admin/prizes": adminEndpoint({
      GET: (_admin, _req, url) => (url.searchParams.has("slug") ? getAdminPrize(slugParam(url)) : listAdminPrizes()),
      POST: async (admin, req) => createPrize(admin, await readJson(req)),
      PUT: async (admin, req, url) => updatePrize(admin, slugParam(url), await readJson(req)),
    }),
    "/api/admin/prizes/image": adminEndpoint({
      POST: async (admin, req) => {
        if (!imageLimit(admin.slackId)) throw new StoreError(429, "too many uploads, try again in a minute");
        const bytes = await readImageBody(req);
        return uploadPrizeImage(admin, { bytes, contentType: req.headers["content-type"], filename: req.headers["x-filename"] });
      },
    }),
    "/api/admin/prizes/archive": adminEndpoint({
      POST: async (admin, req, url) => {
        const body = await readJson(req);
        return setPrizeActive(admin, slugParam(url), body.archived === false);
      },
    }),
    "/api/admin/prizes/reorder": adminEndpoint({
      POST: async (admin, req) => reorderPrizes(admin, (await readJson(req)).slugs),
    }),
    "/api/admin/prizes/regions": adminEndpoint({
      GET: () => ({ regions: listRegions() }),
      PUT: async (admin, req, url) => setPrizeRegions(admin, slugParam(url), (await readJson(req)).regions),
    }),
  };
}

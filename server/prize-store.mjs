import { seedPrizes } from "../src/lib/prizes.mjs";
import { DEFAULT_REGION, REGIONS, isRegion, regionForCountry } from "../src/lib/regions.mjs";
import { formatShells, orderShells, perLabel, shellsFor } from "../src/lib/shells.mjs";
import { StoreError } from "./app-store.mjs";
import { identityFor } from "./identity-store.mjs";
import { getRates, rateAt } from "./rates.mjs";
import { rsvpStore } from "./rsvp-store.mjs";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS prizes (
  id bigserial PRIMARY KEY,
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  image_url text NOT NULL DEFAULT '',
  external_url text,
  category text NOT NULL,
  value_cents integer NOT NULL CHECK (value_cents > 0),
  per_kind text NOT NULL DEFAULT 'none' CHECK (per_kind IN ('none', 'dollar', 'month')),
  per_dollars integer CHECK (per_dollars > 0),
  max_quantity integer NOT NULL DEFAULT 1 CHECK (max_quantity BETWEEN 1 AND 100),
  person_limit integer CHECK (person_limit > 0),
  physical boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((per_kind = 'dollar') = (per_dollars IS NOT NULL))
);
CREATE TABLE IF NOT EXISTS prize_regions (
  prize_id bigint NOT NULL REFERENCES prizes (id) ON DELETE CASCADE,
  region text NOT NULL,
  available boolean NOT NULL DEFAULT true,
  price_cents integer CHECK (price_cents > 0),
  PRIMARY KEY (prize_id, region)
);
`;

const COLUMNS = {
  slug: "slug",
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
  sortOrder: "sort_order",
};

let ready = null;

async function db() {
  const pool = await rsvpStore.db();
  ready ??= seed(pool).catch((err) => {
    ready = null;
    throw err;
  });
  await ready;
  return pool;
}

async function seed(pool) {
  await pool.query(SCHEMA);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('tty-prizes-seed'))");
    const { rows } = await client.query("SELECT count(*)::int AS n FROM prizes");
    if (rows[0].n === 0) {
      for (const prize of seedPrizes()) {
        const keys = Object.keys(COLUMNS);
        await client.query(
          `INSERT INTO prizes (${keys.map((key) => COLUMNS[key]).join(", ")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(", ")})`,
          keys.map((key) => prize[key]),
        );
      }
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export const toPrize = (r, regionRows = []) => ({
  id: String(r.id),
  slug: r.slug,
  name: r.name,
  description: r.description,
  imageUrl: r.image_url,
  externalUrl: r.external_url,
  category: r.category,
  valueCents: r.value_cents,
  perKind: r.per_kind,
  perDollars: r.per_dollars,
  per: perOf(r.per_kind, r.per_dollars),
  maxQuantity: r.max_quantity,
  personLimit: r.person_limit,
  physical: r.physical,
  active: r.active,
  sortOrder: r.sort_order,
  createdAt: r.created_at.toISOString(),
  updatedAt: r.updated_at.toISOString(),
  regions: Object.fromEntries(
    REGIONS.map(({ code }) => {
      const row = regionRows.find((x) => String(x.prize_id) === String(r.id) && x.region === code);
      return [code, { available: row ? row.available : true, priceCents: row?.price_cents ?? null }];
    }),
  ),
});

export function perOf(kind, dollars) {
  if (kind === "month") return "month";
  return kind === "dollar" ? `$${dollars}` : null;
}

export async function listPrizes({ includeInactive = false } = {}) {
  const pool = await db();
  const [prizes, regions] = await Promise.all([
    pool.query(`SELECT * FROM prizes ${includeInactive ? "" : "WHERE active"} ORDER BY sort_order, id`),
    pool.query("SELECT * FROM prize_regions"),
  ]);
  return prizes.rows.map((row) => toPrize(row, regions.rows));
}

async function one(where, value) {
  const pool = await db();
  const { rows } = await pool.query(`SELECT * FROM prizes WHERE ${where}`, [value]);
  if (!rows[0]) return null;
  const regions = await pool.query("SELECT * FROM prize_regions WHERE prize_id = $1", [rows[0].id]);
  return toPrize(rows[0], regions.rows);
}

export const getPrize = (slug) => one("slug = $1", String(slug));
export const getPrizeById = (id) => (/^\d{1,18}$/.test(String(id)) ? one("id = $1", String(id)) : null);

export async function prizeDb() {
  return db();
}

export function regionTerms(prize, region) {
  if (!region) return { available: true, unitValueCents: prize.valueCents, overridden: false };
  const entry = prize.regions[region];
  const available = entry ? entry.available : true;
  const overridden = Boolean(entry?.priceCents);
  return { available, unitValueCents: overridden ? entry.priceCents : prize.valueCents, overridden };
}

export async function priceFor(prize, region, quantity, now = new Date()) {
  const terms = regionTerms(prize, region);
  if (!terms.available) throw new StoreError(409, "this prize isn't available in your region");
  const rate = rateAt(await getRates(), now);
  return {
    region: region ?? null,
    rate,
    unitValueCents: terms.unitValueCents,
    valueCents: terms.unitValueCents * quantity,
    shells: orderShells(terms.unitValueCents, quantity, rate),
  };
}

export async function makerRegion(user) {
  if (user.dev) return DEFAULT_REGION;
  const identity = await identityFor(user.slackId).catch(() => null);
  return regionForCountry(identity?.country);
}

export function unitLabel(per, shells) {
  return `${formatShells(shells)}${perLabel(per)}`;
}

export function catalogEntry(prize, region, rates, now = new Date()) {
  const terms = regionTerms(prize, region);
  const entry = {
    slug: prize.slug,
    name: prize.name,
    description: prize.description,
    image: prize.imageUrl,
    url: prize.externalUrl,
    category: prize.category,
    per: prize.per,
    maxQuantity: prize.maxQuantity,
    personLimit: prize.personLimit,
    physical: prize.physical,
    available: terms.available,
    valueCents: terms.available ? terms.unitValueCents : null,
    shells: null,
    regularShells: null,
    label: null,
    regularLabel: null,
  };
  if (!terms.available) return entry;
  const rate = rateAt(rates, now);
  entry.shells = shellsFor(terms.unitValueCents, rate);
  entry.regularShells = shellsFor(terms.unitValueCents, rates.baseRate);
  entry.label = unitLabel(prize.per, entry.shells);
  entry.regularLabel = unitLabel(prize.per, entry.regularShells);
  return entry;
}

export async function catalogFor(region, now = new Date()) {
  if (region !== null && !isRegion(region)) throw new StoreError(400, "unknown region");
  const [prizes, rates] = await Promise.all([listPrizes(), getRates()]);
  return prizes.map((prize) => catalogEntry(prize, region, rates, now));
}

export async function orderedUnits(slackId, slug) {
  const { rows } = await (await db()).query(
    "SELECT coalesce(sum(quantity), 0)::int AS n FROM orders WHERE slack_id = $1 AND prize = $2 AND status IN ('pending', 'fulfilled')",
    [slackId, slug],
  );
  return rows[0].n;
}

export async function quoteOrder(user, slug, quantity, now = new Date()) {
  const prize = await getPrize(slug);
  if (!prize || !prize.active) throw new StoreError(400, "unknown prize");
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > prize.maxQuantity) {
    throw new StoreError(400, prize.maxQuantity === 1 ? "you can order one of these at a time" : `quantity must be 1 to ${prize.maxQuantity}`);
  }
  if (prize.personLimit != null && quantity > prize.personLimit) {
    throw new StoreError(409, prize.personLimit === 1 ? "you can only order one of these" : `you can order at most ${prize.personLimit} of this`);
  }
  const region = await makerRegion(user);
  if (prize.physical && !region) {
    throw new StoreError(409, "tty doesn't know your country yet. log out and log in again with Hack Club Auth to share your address");
  }
  return { prize, ...(await priceFor(prize, region, quantity, now)) };
}

export async function orderedUnitsBySlug(slackId) {
  const { rows } = await (await db()).query(
    "SELECT prize, sum(quantity)::int AS n FROM orders WHERE slack_id = $1 AND status IN ('pending', 'fulfilled') GROUP BY prize",
    [slackId],
  );
  return Object.fromEntries(rows.map((row) => [row.prize, row.n]));
}

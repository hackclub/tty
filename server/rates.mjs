import { BASE_RATE, toCents } from "../src/lib/shells.mjs";
import { rsvpStore } from "./rsvp-store.mjs";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS shop_rates (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  base_rate numeric(8, 2) NOT NULL DEFAULT ${BASE_RATE} CHECK (base_rate > 0),
  promo_rate numeric(8, 2) CHECK (promo_rate > 0),
  promo_starts_at timestamptz,
  promo_ends_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (promo_ends_at IS NULL OR promo_starts_at IS NULL OR promo_ends_at > promo_starts_at)
);
INSERT INTO shop_rates (id) VALUES (true) ON CONFLICT DO NOTHING;
`;
const CACHE_MS = 10_000;
const MAX_RATE = 1000;

export class RateError extends Error {
  constructor(message) {
    super(message);
    this.status = 400;
  }
}

let ready = null;
let cached = null;

async function db() {
  const pool = await rsvpStore.db();
  ready ??= pool
    .query(SCHEMA)
    .then(() => {})
    .catch((err) => {
      ready = null;
      throw err;
    });
  await ready;
  return pool;
}

const toRates = (r) => ({
  baseRate: Number(r.base_rate),
  promoRate: r.promo_rate === null ? null : Number(r.promo_rate),
  promoStartsAt: r.promo_starts_at,
  promoEndsAt: r.promo_ends_at,
  updatedAt: r.updated_at,
});

export async function getRates() {
  if (cached && cached.expires > Date.now()) return cached.rates;
  const { rows } = await (await db()).query("SELECT * FROM shop_rates WHERE id");
  const rates = toRates(rows[0]);
  cached = { rates, expires: Date.now() + CACHE_MS };
  return rates;
}

function rate(value, label) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0 || n > MAX_RATE || toCents(n) / 100 !== n) throw new RateError(`${label} must be a number of shells per approved hour above 0 with at most 2 decimals`);
  return n;
}

function time(value, label) {
  if (value === null) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new RateError(`${label} must be a date`);
  return date;
}

export async function setRates(changes) {
  const current = await getRates();
  const next = { ...current };
  if ("baseRate" in changes) next.baseRate = rate(changes.baseRate, "earn rate");
  if ("promoRate" in changes) next.promoRate = changes.promoRate === null ? null : rate(changes.promoRate, "event rate");
  if ("promoStartsAt" in changes) next.promoStartsAt = time(changes.promoStartsAt, "event start");
  if ("promoEndsAt" in changes) next.promoEndsAt = time(changes.promoEndsAt, "event end");
  if (next.promoStartsAt && next.promoEndsAt && next.promoEndsAt <= next.promoStartsAt) throw new RateError("the event has to end after it starts");
  const { rows } = await (await db()).query(
    `UPDATE shop_rates SET base_rate = $1, promo_rate = $2, promo_starts_at = $3, promo_ends_at = $4, updated_at = now() WHERE id RETURNING *`,
    [next.baseRate, next.promoRate, next.promoStartsAt, next.promoEndsAt],
  );
  cached = null;
  return toRates(rows[0]);
}

export function promoActive(rates, now = new Date()) {
  return Boolean(rates.promoRate && rates.promoStartsAt && rates.promoEndsAt && rates.promoStartsAt <= now && now < rates.promoEndsAt);
}

export function rateAt(rates, now = new Date()) {
  return promoActive(rates, now) ? rates.promoRate : rates.baseRate;
}

export async function currentRate(now = new Date()) {
  return rateAt(await getRates(), now);
}

export async function rateInfo(now = new Date()) {
  const rates = await getRates();
  const active = promoActive(rates, now);
  return {
    rate: rateAt(rates, now),
    baseRate: rates.baseRate,
    promo: active ? { rate: rates.promoRate, startsAt: rates.promoStartsAt.toISOString(), endsAt: rates.promoEndsAt.toISOString() } : null,
  };
}

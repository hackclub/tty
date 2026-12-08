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

export async function setRates(changes) {
  if (Object.keys(changes).some((key) => key.startsWith("promo"))) throw new RateError("there is no event rate, run an event as a challenge");
  const current = await getRates();
  const baseRate = "baseRate" in changes ? rate(changes.baseRate, "earn rate") : current.baseRate;
  const { rows } = await (await db()).query("UPDATE shop_rates SET base_rate = $1, updated_at = now() WHERE id RETURNING *", [baseRate]);
  cached = null;
  return toRates(rows[0]);
}

export function rateAt(rates) {
  return rates.baseRate;
}

export async function currentRate() {
  return (await getRates()).baseRate;
}

export async function rateInfo() {
  const { baseRate } = await getRates();
  return { rate: baseRate, baseRate, promo: null };
}

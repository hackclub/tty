import { StoreError } from "./app-store.mjs";
import { adminStore } from "./admin-store.mjs";
import { requireOwner } from "./owner.mjs";
import { listPrizes } from "./prize-store.mjs";
import { getRates, rateInfo, setRates } from "./rates.mjs";

const MIN_RATE = 1;
const MAX_RATE = 50;

class BadRequest extends StoreError {
  constructor(message) {
    super(400, message);
  }
}

function rateValue(value, label) {
  const n = typeof value === "string" && value.trim() ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n) || n < MIN_RATE || n > MAX_RATE || Math.round(n * 100) / 100 !== n) {
    throw new BadRequest(`${label} must be between ${MIN_RATE} and ${MAX_RATE} shells per approved hour, with at most 2 decimals`);
  }
  return n;
}

const ratesJson = (r) => ({
  baseRate: r.baseRate,
  updatedAt: r.updatedAt ? new Date(r.updatedAt).toISOString() : null,
});

export async function shopSettings() {
  const [rates, info, prizes] = await Promise.all([getRates(), rateInfo(), listPrizes()]);
  return {
    rates: ratesJson(rates),
    current: info,
    limits: { min: MIN_RATE, max: MAX_RATE },
    prizes: prizes.map(({ slug, name, valueCents }) => ({ slug, name, valueCents })),
  };
}

export async function saveShopSettings(admin, body) {
  requireOwner(admin, "change the shell earn rates");
  const baseRate = rateValue(body.baseRate, "the earn rate");
  if (Object.keys(body).some((key) => key.startsWith("promo"))) throw new BadRequest("there is no event rate, run an event as a challenge");
  const changes = { baseRate };
  const before = ratesJson(await getRates());
  const after = ratesJson(await setRates(changes));
  await adminStore.log(admin, "shop.rates", "shop:rates", null, { before, after });
  return shopSettings();
}

export const HOUR_VALUE_CENTS = 500;
export const BASE_RATE = HOUR_VALUE_CENTS / 100;

export const toCents = (dollars) => Math.round(Number(dollars) * 100);

export function shellsFor(valueCents, rate) {
  const rateCents = toCents(rate);
  if (!Number.isFinite(valueCents) || valueCents <= 0 || !(rateCents > 0)) throw new Error("shellsFor needs a positive value and rate");
  return Math.max(1, Math.floor((valueCents * 100) / rateCents)) / 100;
}

export function formatShells(amount) {
  const shells = Math.round(amount * 100) / 100;
  return `${shells} ${shells === 1 ? "shell" : "shells"}`;
}

export function formatDollars(cents) {
  return cents % 100 === 0 ? `$${cents / 100}` : `$${(cents / 100).toFixed(2)}`;
}

export function perLabel(per) {
  if (per === "month") return " per month";
  return per ? ` per ${per}` : "";
}

export function orderShells(unitValueCents, quantity, rate) {
  return (Math.round(shellsFor(unitValueCents, rate) * 100) * quantity) / 100;
}

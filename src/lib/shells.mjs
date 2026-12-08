export const BASE_RATE = 5;

export const toCents = (dollars) => Math.round(Number(dollars) * 100);

export function shellsFor(valueCents) {
  if (!Number.isFinite(valueCents) || valueCents <= 0) throw new Error("shellsFor needs a positive value");
  return Math.max(1, Math.round(valueCents)) / 100;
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

export function orderShells(unitValueCents, quantity) {
  return (Math.round(shellsFor(unitValueCents) * 100) * quantity) / 100;
}

export function earnedShells(hours, rate) {
  return Math.round(Number(hours) * Number(rate) * 100) / 100;
}

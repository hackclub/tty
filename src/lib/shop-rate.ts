export type RateInfo = { rate: number; baseRate: number; promo: { rate: number; startsAt: string; endsAt: string } | null };

export async function loadRate(): Promise<RateInfo | null> {
  try {
    const res = await fetch("/api/shop/rate");
    if (!res.ok) return null;
    const data = await res.json();
    return typeof data?.rate === "number" && typeof data?.baseRate === "number" ? (data as RateInfo) : null;
  } catch {
    return null;
  }
}

export function untilText(iso: string) {
  return new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export function earnText(info: RateInfo) {
  if (!info.promo) return "";
  return `Every approved hour earns ${info.promo.rate} shells until ${untilText(info.promo.endsAt)}, instead of ${info.baseRate}.`;
}

export function whenPromoEnds(info: RateInfo, callback: () => void) {
  if (!info.promo) return;
  const wait = new Date(info.promo.endsAt).getTime() - Date.now() + 1000;
  if (wait > 0 && wait < 2 ** 31 - 1) window.setTimeout(callback, wait);
}

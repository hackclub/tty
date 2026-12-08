export type RateInfo = { rate: number; baseRate: number };

export type ChallengeRate = { title: string; multiplier: number; endsAt: string; baseRate?: number; shellsPerHour?: number };

export async function loadRate(): Promise<RateInfo | null> {
  try {
    const res = await fetch("/api/shop/rate");
    if (!res.ok) return null;
    const data = await res.json();
    return typeof data?.rate === "number" && typeof data?.baseRate === "number" ? { rate: data.rate, baseRate: data.baseRate } : null;
  } catch {
    return null;
  }
}

export function untilText(iso: string) {
  return new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export function shellsPerHour(baseRate: number, multiplier: number) {
  return Math.round(baseRate * multiplier * 100) / 100;
}

export function shellCount(amount: number) {
  const rounded = Math.round(amount * 100) / 100;
  return `${rounded} ${rounded === 1 ? "shell" : "shells"}`;
}

export function challengeEarns(challenge: ChallengeRate) {
  return typeof challenge.shellsPerHour === "number" ? challenge.shellsPerHour : null;
}

export function challengeLine(challenge: ChallengeRate) {
  const earns = challengeEarns(challenge);
  const ends = new Date(challenge.endsAt).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  const instead = typeof challenge.baseRate === "number" ? ` instead of ${challenge.baseRate}` : "";
  if (earns === null) return `${challenge.title}: join it on your project and the hours you track until ${ends} earn extra shells.`;
  return `${challenge.title}: join it on your project and every hour you track until ${ends} earns ${shellCount(earns)}${instead}.`;
}

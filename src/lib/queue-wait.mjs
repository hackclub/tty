export function formatWait(minutes) {
  const m = Math.max(1, Math.round(Number(minutes) || 0));
  if (m < 60) return `about ${Math.max(5, Math.round(m / 5) * 5)} minutes`;
  const hours = Math.round(m / 60);
  if (hours < 36) return hours === 1 ? "about 1 hour" : `about ${hours} hours`;
  const days = Math.round(m / 1440);
  return `about ${days} days`;
}

export const BUSY_LINE = "Reviews are busy right now, so waits are longer than usual.";

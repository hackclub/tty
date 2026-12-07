export const FAST_PASS_HOURS = 10;
export const DEFAULT_REVIEW_MINUTES = 15;
export const MIN_REVIEW_SAMPLES = 5;
export const MIN_REVIEW_MINUTES = 2;
export const MAX_REVIEW_MINUTES = 120;
export const BUSY_QUEUE_LENGTH = 25;
export const REVIEW_GAP_MAX_MINUTES = 30;

export const FAST_PASS_SQL = `(coalesce(p.claimed_hours, 0) >= ${FAST_PASS_HOURS})`;
export const QUEUE_ORDER = `${FAST_PASS_SQL} DESC, coalesce(p.submitted_at, p.updated_at) ASC, p.id ASC`;

export const isFastPass = (claimedHours) => Number(claimedHours ?? 0) >= FAST_PASS_HOURS;

export function perReviewMinutes(median, samples) {
  if (!(samples >= MIN_REVIEW_SAMPLES) || !Number.isFinite(median)) return DEFAULT_REVIEW_MINUTES;
  return Math.min(MAX_REVIEW_MINUTES, Math.max(MIN_REVIEW_MINUTES, Math.round(median * 10) / 10));
}

export function waitMinutes({ stage, position, perReview }) {
  const reviews = Math.max(0, position - 1) + (stage === "t1" ? 2 : 1);
  return Math.round(reviews * perReview);
}

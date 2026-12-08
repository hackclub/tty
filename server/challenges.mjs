import { sanitize } from "../src/lib/chat-shared.mjs";
import { StoreError, appStore } from "./app-store.mjs";
import { adminStore } from "./admin-store.mjs";
import { requireOwner } from "./owner.mjs";
import { getRates } from "./rates.mjs";

export const CHALLENGE_LIMITS = { title: 80, description: 500, minMultiplier: 1.01, maxMultiplier: 3 };
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

class Invalid extends StoreError {
  constructor(message) {
    super(400, message);
  }
}

const iso = (value) => (value ? value.toISOString() : null);

export const toChallenge = (r) => ({
  slug: r.slug,
  title: r.title,
  description: r.description,
  multiplier: Number(r.multiplier),
  startsAt: iso(r.starts_at),
  endsAt: iso(r.ends_at),
  active: r.active === true,
  running: r.running === true,
  createdAt: iso(r.created_at),
  updatedAt: iso(r.updated_at),
  ...(r.entries !== undefined && { entries: Number(r.entries), shipped: Number(r.shipped) }),
});

const shellsPerHour = (baseRate, multiplier) => Math.round(baseRate * multiplier * 100) / 100;

async function priced(challenges) {
  const { baseRate } = await getRates();
  return challenges.map((c) => ({ ...c, baseRate, shellsPerHour: shellsPerHour(baseRate, c.multiplier) }));
}

const RUNNING = "(c.active AND c.starts_at <= now() AND now() < c.ends_at)";

export async function listChallenges() {
  const { rows } = await (await appStore.db()).query(
    `SELECT c.*, ${RUNNING} AS running,
       (SELECT count(*) FROM projects p WHERE p.challenge_slug = c.slug) AS entries,
       (SELECT count(*) FROM projects p WHERE p.challenge_slug = c.slug AND p.challenge_multiplier IS NOT NULL) AS shipped
     FROM challenges c ORDER BY c.ends_at DESC, c.id DESC`,
  );
  const challenges = await priced(rows.map(toChallenge));
  return { challenges, baseRate: (await getRates()).baseRate, limits: CHALLENGE_LIMITS };
}

export async function activeChallenges(db) {
  const { rows } = await (db ?? (await appStore.db())).query(`SELECT c.*, ${RUNNING} AS running FROM challenges c WHERE ${RUNNING} ORDER BY c.ends_at ASC, c.id ASC`);
  return priced(rows.map(toChallenge));
}

export async function runningChallenge(db, slug) {
  if (!slug) return null;
  const { rows } = await db.query(`SELECT c.*, ${RUNNING} AS running FROM challenges c WHERE c.slug = $1 AND ${RUNNING}`, [slug]);
  return rows[0] ? toChallenge(rows[0]) : null;
}

function text(value, max, label, { required = false } = {}) {
  const clean = sanitize(typeof value === "string" ? value : "").trim();
  if (required && !clean) throw new Invalid(`${label} is required`);
  if (clean.length > max) throw new Invalid(`${label} must be at most ${max} characters`);
  return clean;
}

async function resolveMultiplier(body, fallback) {
  if (body.shellsPerHour === undefined || body.shellsPerHour === null || body.shellsPerHour === "") return body.multiplier === undefined && fallback !== undefined ? fallback : multiplier(body.multiplier);
  if (body.multiplier !== undefined) throw new Invalid("give the multiplier or shells per hour, not both");
  const perHour = typeof body.shellsPerHour === "string" ? Number(body.shellsPerHour) : body.shellsPerHour;
  if (typeof perHour !== "number" || !Number.isFinite(perHour) || perHour <= 0) throw new Invalid("shells per hour must be a number above 0");
  const { baseRate } = await getRates();
  return multiplier(Math.round((perHour / baseRate) * 100) / 100);
}

function multiplier(value) {
  const n = typeof value === "string" && value.trim() ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n) || Math.round(n * 100) / 100 !== n || n < CHALLENGE_LIMITS.minMultiplier || n > CHALLENGE_LIMITS.maxMultiplier) {
    throw new Invalid(`the multiplier must be a number from ${CHALLENGE_LIMITS.minMultiplier} to ${CHALLENGE_LIMITS.maxMultiplier} with at most 2 decimals, like 1.10`);
  }
  return n;
}

function moment(value, label) {
  const date = typeof value === "string" && value.trim() ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) throw new Invalid(`${label} must be a date and time`);
  return date;
}

const slugFromTitle = (title) =>
  title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);

async function find(db, slug) {
  const { rows } = await db.query(`SELECT c.*, ${RUNNING} AS running FROM challenges c WHERE c.slug = $1`, [slug]);
  return rows[0] ? toChallenge(rows[0]) : null;
}

export async function createChallenge(admin, body) {
  requireOwner(admin, "create challenges");
  const title = text(body.title, CHALLENGE_LIMITS.title, "the title", { required: true });
  const slug = typeof body.slug === "string" && body.slug.trim() ? body.slug.trim() : slugFromTitle(title);
  if (!slug || slug.length > 60 || !SLUG.test(slug)) throw new Invalid("the slug must be lowercase letters and digits separated by dashes");
  const startsAt = moment(body.startsAt, "the start");
  const endsAt = moment(body.endsAt, "the end");
  if (endsAt <= startsAt) throw new Invalid("the challenge has to end after it starts");
  const fields = {
    description: text(body.description, CHALLENGE_LIMITS.description, "the description"),
    multiplier: await resolveMultiplier(body, undefined),
    active: body.active === undefined ? true : body.active === true,
  };
  const db = await appStore.db();
  if (await find(db, slug)) throw new StoreError(409, `a challenge with the slug ${slug} already exists`);
  await db.query(
    "INSERT INTO challenges (slug, title, description, multiplier, starts_at, ends_at, active) VALUES ($1, $2, $3, $4, $5, $6, $7)",
    [slug, title, fields.description, fields.multiplier, startsAt, endsAt, fields.active],
  );
  const challenge = (await priced([await find(db, slug)]))[0];
  await adminStore.log(admin, "challenge.create", `challenge:${slug}`, null, { title, multiplier: fields.multiplier, endsAt: challenge.endsAt });
  return { challenge };
}

export async function updateChallenge(admin, slug, body) {
  requireOwner(admin, "change challenges");
  const db = await appStore.db();
  const before = await find(db, slug);
  if (!before) throw new StoreError(404, "that challenge doesn't exist");
  const next = {
    title: body.title === undefined ? before.title : text(body.title, CHALLENGE_LIMITS.title, "the title", { required: true }),
    description: body.description === undefined ? before.description : text(body.description, CHALLENGE_LIMITS.description, "the description"),
    multiplier: await resolveMultiplier(body, before.multiplier),
    startsAt: body.startsAt === undefined ? new Date(before.startsAt) : moment(body.startsAt, "the start"),
    endsAt: body.endsAt === undefined ? new Date(before.endsAt) : moment(body.endsAt, "the end"),
    active: body.active === undefined ? before.active : body.active === true,
  };
  if (next.endsAt <= next.startsAt) throw new Invalid("the challenge has to end after it starts");
  await db.query(
    "UPDATE challenges SET title = $2, description = $3, multiplier = $4, starts_at = $5, ends_at = $6, active = $7, updated_at = now() WHERE slug = $1",
    [slug, next.title, next.description, next.multiplier, next.startsAt, next.endsAt, next.active],
  );
  const challenge = (await priced([await find(db, slug)]))[0];
  await adminStore.log(admin, "challenge.update", `challenge:${slug}`, null, {
    before: { title: before.title, multiplier: before.multiplier, startsAt: before.startsAt, endsAt: before.endsAt, active: before.active },
    after: { title: challenge.title, multiplier: challenge.multiplier, startsAt: challenge.startsAt, endsAt: challenge.endsAt, active: challenge.active },
  });
  return { challenge };
}

export function adminChallengeRoutes({ adminEndpoint, readJson }) {
  const slugParam = (url) => {
    const slug = url.searchParams.get("slug") ?? "";
    if (!slug || slug.length > 60 || !SLUG.test(slug)) throw new Invalid("missing or invalid slug");
    return slug;
  };
  return {
    "/api/admin/challenges": adminEndpoint({
      GET: () => listChallenges(),
      POST: async (admin, req) => createChallenge(admin, await readJson(req)),
      PUT: async (admin, req, url) => updateChallenge(admin, slugParam(url), await readJson(req)),
    }),
  };
}

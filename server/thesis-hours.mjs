import { hackatimeWindowProjects, HackatimeError } from "./hackatime.mjs";
import { hackatimeStore } from "./hackatime-store.mjs";
import { rsvpStore } from "./rsvp-store.mjs";
import { hmacHex, safeEqual } from "./keys.mjs";
import { clientIp, createRateLimiter, json, rateKey } from "./http.mjs";
import { appStore } from "./app-store.mjs";
import { isSlackId } from "./slack-invite.mjs";

const MAX_BODY_BYTES = 16 * 1024;
const WINDOW_SECONDS = 300;
const MAX_PROJECTS = 20;
const MAX_NAME_LENGTH = 200;
const MAX_WINDOW_DAYS = 400;
const DAY_MS = 86_400_000;

const REPLAY_SECONDS = 2 * WINDOW_SECONDS;
const PRUNE_EVERY_MS = 30_000;
const addressLimit = createRateLimiter({ limit: 600, windowMs: 60_000 });

const SCHEMA = `
CREATE TABLE IF NOT EXISTS thesis_hours_replays (
  signature text PRIMARY KEY,
  seen_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS thesis_hours_replays_seen ON thesis_hours_replays (seen_at);
`;

let ready = null;
let prunedAt = 0;

async function replayDb() {
  const pool = await appStore.db();
  ready ??= pool.query(SCHEMA).catch((err) => {
    ready = null;
    throw err;
  });
  await ready;
  return pool;
}

export const replayStore = {
  async claim(signature) {
    const pool = await replayDb();
    if (Date.now() - prunedAt >= PRUNE_EVERY_MS) {
      prunedAt = Date.now();
      pool.query(`DELETE FROM thesis_hours_replays WHERE seen_at < now() - make_interval(secs => ${REPLAY_SECONDS})`).catch(() => {});
    }
    await pool.query(`DELETE FROM thesis_hours_replays WHERE signature = $1 AND seen_at < now() - make_interval(secs => ${REPLAY_SECONDS})`, [signature]);
    const { rowCount } = await pool.query("INSERT INTO thesis_hours_replays (signature) VALUES ($1) ON CONFLICT DO NOTHING", [signature]);
    return rowCount === 1;
  },
  async reset() {
    const pool = await replayDb();
    await pool.query("DELETE FROM thesis_hours_replays");
  },
};

export const resetThesisReplays = () => replayStore.reset();

const secret = () => (process.env.THESIS_SIGNING_SECRET ?? "").trim();

function readRaw(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size <= MAX_BODY_BYTES) chunks.push(chunk);
    });
    req.on("end", () => (size > MAX_BODY_BYTES ? reject(Object.assign(new Error("too large"), { tooLarge: true })) : resolve(Buffer.concat(chunks))));
    req.on("error", reject);
  });
}

function signatureOf(req, raw, now) {
  const stamp = String(req.headers["x-ari-timestamp"] ?? "");
  const signature = String(req.headers["x-ari-signature"] ?? "");
  if (!/^\d{1,12}$/.test(stamp) || !/^[0-9a-f]{64}$/.test(signature)) return null;
  if (Math.abs(now / 1000 - Number(stamp)) > WINDOW_SECONDS) return null;
  if (!safeEqual(hmacHex(secret(), Buffer.concat([Buffer.from(`${stamp}.`), raw])), signature)) return null;
  return signature;
}

const isDay = (value) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;

function parseRequest(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const { maker, projects, start, end } = body;
  if (!maker || typeof maker !== "object" || Array.isArray(maker)) return null;
  if (!Array.isArray(projects) || projects.length < 1 || projects.length > MAX_PROJECTS) return null;
  if (!projects.every((name) => typeof name === "string" && name.trim() && name.length <= MAX_NAME_LENGTH)) return null;
  if (!isDay(start) || !isDay(end) || start > end) return null;
  const days = (new Date(`${end}T00:00:00Z`) - new Date(`${start}T00:00:00Z`)) / DAY_MS + 1;
  if (days > MAX_WINDOW_DAYS) return null;
  const slackId = isSlackId(maker.slack_id) ? maker.slack_id : null;
  const hackatimeId = typeof maker.hackatime_id === "string" && /^[1-9]\d{0,17}$/.test(maker.hackatime_id) ? maker.hackatime_id : null;
  return { slackId, hackatimeId, projects: [...new Set(projects)], start, end };
}

async function findMaker({ slackId, hackatimeId }) {
  if (slackId && ((await hackatimeStore.get(slackId)) || (await rsvpStore.get(slackId)))) return slackId;
  if (hackatimeId) return hackatimeStore.slackIdForHackatimeId(hackatimeId);
  return null;
}

const empty = (state) => ({ state, projects: [] });

export async function thesisHours({ slackId, hackatimeId, projects, start, end }) {
  const maker = await findMaker({ slackId, hackatimeId });
  if (!maker) return empty("unknown_user");
  const found = await hackatimeWindowProjects(maker, { start, end });
  if (found.state !== "ok") return empty(found.state);
  const byName = new Map(found.projects.map((project) => [project.name.toLowerCase(), project.seconds]));
  return {
    state: "ok",
    projects: projects.map((name) => ({ name, seconds: byName.get(name.toLowerCase()) ?? 0, days: null, ai_seconds: null })),
  };
}

export async function thesisRoute(req, res) {
  if (!secret()) return json(res, 404, { error: "not found" });
  if (req.method !== "POST") return json(res, 405, { error: "method not allowed" });
  if (!addressLimit(rateKey(clientIp(req)))) return json(res, 429, { error: "rate_limited" }, { "retry-after": "60" });
  let raw;
  try {
    raw = await readRaw(req);
  } catch (err) {
    if (err.tooLarge) return json(res, 413, { error: "request body too large" });
    return json(res, 400, { error: "invalid_request" });
  }
  const signature = signatureOf(req, raw, Date.now());
  if (!signature) return json(res, 401, { error: "unauthorized" });
  let fresh;
  try {
    fresh = await replayStore.claim(signature);
  } catch {
    return json(res, 503, { error: "unavailable" }, { "retry-after": "5" });
  }
  if (!fresh) return json(res, 401, { error: "unauthorized" });
  let body;
  try {
    body = JSON.parse(raw.toString("utf8"));
  } catch {
    return json(res, 400, { error: "invalid_json" });
  }
  const parsed = parseRequest(body);
  if (!parsed) return json(res, 400, { error: "invalid_request" });
  try {
    return json(res, 200, await thesisHours(parsed));
  } catch (err) {
    if (err instanceof HackatimeError) return json(res, 502, { error: "hackatime_unavailable" });
    throw err;
  }
}

export const thesisRoutes = { "/api/thesis/hackatime": thesisRoute };

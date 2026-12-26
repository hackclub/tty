import { appStore } from "./app-store.mjs";
import { clientIp, createRateLimiter, json, send } from "./http.mjs";
import { rawFileUrl } from "./repo-host.mjs";
import { hostIsPublic, safeGet } from "./safe-fetch.mjs";
import { screenshotUrlProblem } from "./unified.mjs";

const PAGE_SIZE = 12;
const MAX_PAGE = 1000;
const LIST_TTL_MS = 60_000;
const IMAGE_TTL_MS = 10 * 60_000;
const IMAGE_MAX_BYTES = 3 * 1024 * 1024;
const IMAGE_CACHE_ENTRIES = 60;
const MAX_HOPS = 3;

const listLimit = createRateLimiter({ limit: 120, windowMs: 60_000 });
const imageLimit = createRateLimiter({ limit: 120, windowMs: 60_000 });
const listCache = new Map();
const imageCache = new Map();
let generation = 0;

const bannedIds = () =>
  (process.env.BANNED_SLACK_IDS ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);

const hideSeeded = () => process.env.NODE_ENV === "production";

const VISIBLE = `p.status = 'approved' AND p.show_in_gallery AND p.screenshot_url <> ''
  AND NOT (p.slack_id = ANY($1::text[]))
  AND NOT EXISTS (SELECT 1 FROM bans b WHERE b.slack_id = p.slack_id AND b.lifted_at IS NULL)
  AND (NOT $2 OR p.slack_id NOT LIKE 'UFAKE%')`;

const httpUrl = (value) => (/^https?:\/\//i.test(value) ? value : "");

export async function galleryPage(page) {
  const key = `${page}:${hideSeeded()}:${bannedIds().join(",")}`;
  const hit = listCache.get(key);
  if (hit && hit.until > Date.now()) return hit.data;
  const started = generation;
  const db = await appStore.db();
  const params = [bannedIds(), hideSeeded()];
  const [rows, total] = await Promise.all([
    db.query(
      `SELECT p.id, p.name, p.description, p.code_url, p.demo_url, p.reviewed_at, p.updated_at, coalesce(s.name, 'someone') AS maker
       FROM projects p LEFT JOIN rsvps s ON s.slack_id = p.slack_id
       WHERE ${VISIBLE} ORDER BY coalesce(p.reviewed_at, p.updated_at) DESC, p.id DESC LIMIT ${PAGE_SIZE} OFFSET ${(page - 1) * PAGE_SIZE}`,
      params,
    ),
    db.query(`SELECT count(*)::int AS n FROM projects p WHERE ${VISIBLE}`, params),
  ]);
  const count = total.rows[0].n;
  const data = {
    projects: rows.rows.map((r) => ({
      id: String(r.id),
      name: r.name,
      description: r.description,
      maker: r.maker,
      codeUrl: httpUrl(r.code_url),
      demoUrl: httpUrl(r.demo_url),
      screenshot: `/api/gallery/image?id=${r.id}`,
      approvedAt: (r.reviewed_at ?? r.updated_at).toISOString(),
    })),
    page,
    pageSize: PAGE_SIZE,
    total: count,
    nextPage: page * PAGE_SIZE < count ? page + 1 : null,
  };
  if (started !== generation) return data;
  if (listCache.size > 200) listCache.clear();
  listCache.set(key, { data, until: Date.now() + LIST_TTL_MS });
  return data;
}

function sniff(body) {
  if (body.length > 8 && body.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (body.length > 3 && body[0] === 0xff && body[1] === 0xd8 && body[2] === 0xff) return "image/jpeg";
  if (body.length > 12 && body.toString("latin1", 0, 4) === "RIFF" && body.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  return null;
}

async function fetchImage(raw) {
  if (screenshotUrlProblem(raw)) return null;
  let url = new URL(rawFileUrl(raw));
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    const res = await safeGet(url, { headers: { "user-agent": "tty-gallery", accept: "image/png,image/jpeg,image/webp" }, timeoutMs: 6000, maxBytes: IMAGE_MAX_BYTES });
    const location = res.headers.location;
    if (res.status >= 300 && res.status < 400 && location) {
      url = new URL(location, url);
      if (url.protocol !== "https:" || url.username || url.password || !hostIsPublic(url.hostname)) return null;
      continue;
    }
    if (res.status !== 200 || res.truncated) return null;
    const type = sniff(res.body);
    return type ? { type, body: res.body } : null;
  }
  return null;
}

export function forgetGalleryProject(id) {
  generation++;
  listCache.clear();
  imageCache.delete(String(id));
}

async function image(id) {
  const db = await appStore.db();
  const { rows } = await db.query(`SELECT p.screenshot_url FROM projects p WHERE p.id = $3 AND ${VISIBLE}`, [bannedIds(), hideSeeded(), id]);
  const source = rows[0]?.screenshot_url;
  if (!source) {
    imageCache.delete(id);
    return null;
  }
  const hit = imageCache.get(id);
  if (hit && hit.source === source && hit.until > Date.now()) return hit.value;
  const value = await fetchImage(source).catch(() => null);
  imageCache.delete(id);
  if (imageCache.size >= IMAGE_CACHE_ENTRIES) imageCache.delete(imageCache.keys().next().value);
  imageCache.set(id, { source, value, until: Date.now() + (value ? IMAGE_TTL_MS : 60_000) });
  return value;
}

const fail = (res) => json(res, 500, { error: "something went wrong" });

export const galleryRoutes = {
  "/api/gallery": async (req, res, url) => {
    if (req.method !== "GET" && req.method !== "HEAD") return json(res, 405, { error: "method not allowed" });
    if (!listLimit(clientIp(req))) return json(res, 429, { error: "too many requests" }, { "retry-after": "60" });
    const page = Number(url.searchParams.get("page") ?? 1);
    if (!Number.isInteger(page) || page < 1 || page > MAX_PAGE) return json(res, 400, { error: "invalid page" });
    try {
      return json(res, 200, await galleryPage(page), { "cache-control": "public, max-age=60" });
    } catch (err) {
      console.error("gallery failed:", err?.message ?? err);
      return fail(res);
    }
  },
  "/api/gallery/image": async (req, res, url) => {
    if (req.method !== "GET" && req.method !== "HEAD") return json(res, 405, { error: "method not allowed" });
    if (!imageLimit(clientIp(req))) return json(res, 429, { error: "too many requests" }, { "retry-after": "60" });
    const id = url.searchParams.get("id") ?? "";
    if (!/^[1-9]\d{0,17}$/.test(id)) return json(res, 400, { error: "invalid id" });
    try {
      const found = await image(id);
      if (!found) return json(res, 404, { error: "not found" });
      return send(res, 200, req.method === "HEAD" ? "" : found.body, { "content-type": found.type, "cache-control": "public, max-age=300", "x-content-type-options": "nosniff", "content-length": found.body.length });
    } catch (err) {
      console.error("gallery image failed:", err?.message ?? err);
      return fail(res);
    }
  },
};

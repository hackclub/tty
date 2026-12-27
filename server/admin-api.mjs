import { StoreError } from "./app-store.mjs";
import { referralOverview, referralsCsv, referrerDetail } from "./admin-insights.mjs";
import { stats, statsCsv } from "./admin-stats.mjs";
import { TRAFFIC_RANGES } from "./admin-traffic.mjs";
import { adminStore } from "./admin-store.mjs";
import { createChallenge, listChallenges, updateChallenge } from "./challenges.mjs";
import { createRateLimiter, json, normalizedPath, send, sameOrigin } from "./http.mjs";
import { allows, roleFor } from "./roles.mjs";
import { getSession, staffSessionProblem } from "./session.mjs";
import { isSlackId } from "./slack-invite.mjs";
import { MAX_REFERRAL_REWARD, getReferralRewards, setReferralRewards } from "./settings.mjs";

const MAX_BODY = 16 * 1024;
const MAX_OFFSET = 1_000_000;
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const readLimit = createRateLimiter({ limit: 300, windowMs: 60_000 });
const writeLimit = createRateLimiter({ limit: 60, windowMs: 60_000 });

function readJson(req) {
  return new Promise((resolve, reject) => {
    if (!String(req.headers["content-type"] ?? "").startsWith("application/json")) return reject(new StoreError(400, "expected a JSON body"));
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new StoreError(413, "request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
        resolve(value);
      } catch {
        reject(new StoreError(400, "invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

class CsvFile {
  constructor(name, body) {
    this.name = name;
    this.body = body;
  }
}

function oneOf(value, allowed) {
  return allowed.includes(value) ? value : "";
}

function failure(res, err) {
  if (err instanceof StoreError) return json(res, err.status, { error: err.message });
  if (/DATABASE_URL/.test(err?.message ?? "")) return json(res, 503, { error: "the database isn't set up on this server" });
  console.error("admin api failed:", err);
  return json(res, 500, { error: "something went wrong" });
}

async function adminFor(req) {
  const user = getSession(req);
  if (!user) return { status: 401, error: "log in first" };
  const problem = staffSessionProblem(user);
  if (problem) return { status: problem.status, error: problem.message };
  const role = await roleFor(user.slackId);
  if (!allows(role, "admin")) return { status: 404, error: "not found" };
  return { admin: { slackId: user.slackId, name: user.name, role } };
}

function adminEndpoint(methods) {
  return async (req, res, url) => {
    try {
      const { admin, status, error } = await adminFor(req);
      if (!admin) return json(res, status, { error });
      const handler = methods[req.method];
      if (!handler) return json(res, 405, { error: "method not allowed" });
      if (req.method === "GET") {
        if (!readLimit(admin.slackId)) return json(res, 429, { error: "too many requests, slow down" }, { "retry-after": "60" });
      } else {
        if (!sameOrigin(req)) return json(res, 403, { error: "forbidden" });
        if (!writeLimit(admin.slackId)) return json(res, 429, { error: "too many changes, slow down" }, { "retry-after": "60" });
      }
      const result = await handler(admin, req, url);
      if (!(result instanceof CsvFile)) return json(res, 200, result);
      return send(res, 200, result.body, { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${result.name}"`, "cache-control": "no-store" });
    } catch (err) {
      return failure(res, err);
    }
  };
}

function trafficQuery(url) {
  const range = oneOf(url.searchParams.get("range") ?? "", Object.keys(TRAFFIC_RANGES)) || "7d";
  const date = (name) => (/^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get(name) ?? "") ? url.searchParams.get(name) : "");
  return { range, from: date("from"), to: date("to") };
}

function slugParam(url) {
  const slug = url.searchParams.get("slug") ?? "";
  if (!slug || slug.length > 60 || !SLUG.test(slug)) throw new StoreError(400, "missing or invalid slug");
  return slug;
}

export const adminRoutes = {
  "/api/admin/referrals": adminEndpoint({
    GET: async () => ({ settings: { ...(await getReferralRewards()), max: MAX_REFERRAL_REWARD }, overview: await referralOverview() }),
    POST: async (admin, req) => {
      const body = await readJson(req);
      const before = await getReferralRewards();
      const after = await setReferralRewards(admin, { active: body.active, passive: body.passive });
      await adminStore.log(admin, "shop.referral_reward", "shop:referral_reward", null, { before, after });
      return { settings: { ...after, max: MAX_REFERRAL_REWARD } };
    },
  }),
  "/api/admin/challenges": adminEndpoint({
    GET: () => listChallenges(),
    POST: async (admin, req) => createChallenge(admin, await readJson(req)),
    PUT: async (admin, req, url) => updateChallenge(admin, slugParam(url), await readJson(req)),
  }),
  "/api/admin/analytics": adminEndpoint({
    GET: (_admin, _req, url) => stats(url.searchParams.get("section") ?? "", trafficQuery(url)),
  }),
  "/api/admin/referrers": adminEndpoint({
    GET: (_admin, _req, url) => {
      const id = url.searchParams.get("id");
      if (id !== null) {
        if (id.length > 32 || !isSlackId(id)) throw new StoreError(400, "missing or invalid id");
        return referrerDetail(id);
      }
      const offset = Number(url.searchParams.get("offset") ?? 0);
      if (!Number.isSafeInteger(offset) || offset < 0 || offset > MAX_OFFSET) throw new StoreError(400, "invalid offset");
      return referralOverview({ flagged: url.searchParams.get("flagged") === "1", q: (url.searchParams.get("q") ?? "").trim().slice(0, 80).toLowerCase(), offset });
    },
  }),
  "/api/admin/export": adminEndpoint({
    GET: async (admin, _req, url) => {
      const table = url.searchParams.get("table") ?? "";
      const body = table === "referrers" ? await referralsCsv(admin) : await statsCsv(table, trafficQuery(url));
      return new CsvFile(`tty-${table}.csv`, body);
    },
  }),
};

export function isAdminPage(pathname) {
  const decoded = normalizedPath(pathname);
  if (decoded === null) return false;
  const bare = decoded.replace(/\.(br|gz)$/, "").replace(/\.html$/, "").replace(/\/index$/, "");
  return bare === "/admin" || bare === "/admin/";
}

export function notAdmin(res, plain = { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" }) {
  const thesisAdminUrl = (process.env.THESIS_ADMIN_URL ?? "").trim();
  if (thesisAdminUrl) return send(res, 302, "", { location: thesisAdminUrl, "cache-control": "no-store" });
  return send(res, 404, "not found\n", plain);
}

export async function adminPage(req, res, serveStatic) {
  const plain = { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" };
  if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, "method not allowed\n", plain);
  const user = getSession(req);
  if (user && staffSessionProblem(user)?.status === 503) return send(res, 503, "try again in a moment\n", { ...plain, "retry-after": "5" });
  if (!user || staffSessionProblem(user)) return send(res, 302, "", { location: "/api/auth/login?next=/admin", "cache-control": "no-store" });
  if (!allows(await roleFor(user.slackId), "admin")) return notAdmin(res, plain);
  if (!readLimit(user.slackId)) return send(res, 429, "too many requests\n", { ...plain, "retry-after": "60" });
  return serveStatic(req, res, "/admin/index.html");
}

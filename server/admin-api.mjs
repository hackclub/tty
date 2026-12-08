import { sanitize } from "../src/lib/chat-shared.mjs";
import { StoreError } from "./app-store.mjs";
import { DASHBOARD_RANGES, RANGES, SIGNUP_FILTERS, SIGNUP_SORTS, analytics, dashboard, listSignups, referralOverview, referralsCsv, referrerDetail, signupsCsv } from "./admin-insights.mjs";
import { adminPrizeRoutes } from "./admin-prizes.mjs";
import { adminChallengeRoutes } from "./challenges.mjs";
import { TRAFFIC_RANGES, TRAFFIC_TABLES, liability, trafficCsv, trafficReport } from "./admin-traffic.mjs";
import { serverEvent } from "./traffic.mjs";
import { listPrizes } from "./prize-store.mjs";
import { ORDER_STATUSES, PROJECT_STATUSES, QUEUE_TABS, adminStore } from "./admin-store.mjs";
import { report as envReport } from "./env-check.mjs";
import { hackatimeStartDate } from "./hackatime.mjs";
import { createRateLimiter, json, normalizedPath, origin, send, sameOrigin } from "./http.mjs";
import { IDENTITY_KEYS, identityFor, identityStatus } from "./identity-store.mjs";
import { getRates, rateInfo, setRates } from "./rates.mjs";
import { MAX_REFERRAL_REWARD, getReferralRewards, setReferralRewards } from "./settings.mjs";
import { evidenceFlags, evidenceFor, fetchImage } from "./review-evidence.mjs";
import { unifiedAdminRoutes } from "./unified.mjs";
import { allows, grantRole, removeRole, roleFor, team } from "./roles.mjs";
import { isOwner, requireOwner } from "./owner.mjs";
import { IDENTITY_LIMIT_MESSAGE, identityReadAllowed } from "./identity-limit.mjs";
import { getSession, staffSessionProblem } from "./session.mjs";
import { isSlackId } from "./slack-invite.mjs";
import { sendAvatar, slackAvatar } from "./slack-profile.mjs";

const MAX_BODY = 16 * 1024;
const readLimit = createRateLimiter({ limit: 300, windowMs: 60_000 });
const writeLimit = createRateLimiter({ limit: 60, windowMs: 60_000 });
const evidenceLimit = createRateLimiter({ limit: 20, windowMs: 60_000 });
const ASSET = /^\/admin\/assets\/[\w.-]+$/;
const MIN_RATE = 1;
const MAX_RATE = 50;
const exportLimit = createRateLimiter({ limit: 10, windowMs: 60_000 });
const imageLimit = createRateLimiter({ limit: 60, windowMs: 60_000 });

async function gateRole(user, minRole) {
  const role = await roleFor(user.slackId);
  return allows(role, minRole) ? role : null;
}

class BadRequest extends StoreError {
  constructor(message) {
    super(400, message);
  }
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    if (!String(req.headers["content-type"] ?? "").startsWith("application/json")) return reject(new BadRequest("expected a JSON body"));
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
        reject(new BadRequest("invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

export function note(value) {
  if (typeof value !== "string") return "";
  return value.slice(0, 4000).split(/\r?\n/).map(sanitize).join("\n").replace(/\n{3,}/g, "\n\n").trim();
}


function idParam(url) {
  const id = url.searchParams.get("id") ?? "";
  if (!/^\d{1,18}$/.test(id)) throw new BadRequest("missing or invalid id");
  return id;
}

function slackParam(url, name = "slackId") {
  const id = url.searchParams.get(name) ?? "";
  if (id.length > 32 || !isSlackId(id)) throw new BadRequest("missing or invalid slack id");
  return id;
}

function oneOf(value, allowed) {
  return allowed.includes(value) ? value : "";
}

function trafficQuery(url) {
  const range = oneOf(url.searchParams.get("range") ?? "", Object.keys(TRAFFIC_RANGES)) || "7d";
  const date = (name) => (/^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get(name) ?? "") ? url.searchParams.get(name) : "");
  return { range, from: date("from"), to: date("to") };
}

function search(url) {
  return sanitize(url.searchParams.get("q") ?? "").trim().slice(0, 100);
}

export async function evidence(id, refresh, role = null) {
  const project = await adminStore.projectForEvidence(id, { unshipped: role === "admin" });
  const found = await evidenceFor(project, { refresh });
  return { evidence: found, flags: evidenceFlags(project, found, { eventStart: hackatimeStartDate() }) };
}

const SHIPPING_KEYS = IDENTITY_KEYS.filter((key) => key !== "birthday");

function ageInYears(birthday) {
  const born = new Date(`${birthday}T00:00:00Z`);
  if (typeof birthday !== "string" || Number.isNaN(born.getTime())) return null;
  const now = new Date();
  let years = now.getUTCFullYear() - born.getUTCFullYear();
  if (now.getUTCMonth() < born.getUTCMonth() || (now.getUTCMonth() === born.getUTCMonth() && now.getUTCDate() < born.getUTCDate())) years--;
  return years;
}

export async function shippingDetails(slackId) {
  const [identity, status] = await Promise.all([identityFor(slackId), identityStatus(slackId)]);
  if (!identity) return { identity: null, complete: false, missing: status.missing };
  const fields = Object.fromEntries(SHIPPING_KEYS.map((key) => [key, typeof identity[key] === "string" ? identity[key] : ""]));
  return {
    identity: { ...fields, verificationStatus: status.verificationStatus, ageYears: ageInYears(identity.birthday), updatedAt: identity.updatedAt ?? null },
    complete: status.complete,
    missing: status.missing,
  };
}

const identityLimit = createRateLimiter({ limit: 30, windowMs: 60_000 });

const shippingRoute = async (admin, req, url) => {
  if (req.method !== "GET") throw new StoreError(405, "method not allowed");
  const orderId = url.searchParams.get("order");
  let slackId;
  let target;
  if (orderId !== null) {
    if (!/^\d{1,18}$/.test(orderId)) throw new BadRequest("missing or invalid order id");
    const { rows } = await (await adminStore.db()).query("SELECT slack_id FROM orders WHERE id = $1", [orderId]);
    if (!rows[0]) throw new StoreError(404, "order not found");
    slackId = rows[0].slack_id;
    target = `order:${orderId}`;
  } else {
    slackId = slackParam(url);
    const { rows } = await (await adminStore.db()).query(
      "SELECT 1 FROM orders WHERE slack_id = $1 UNION ALL SELECT 1 FROM projects WHERE slack_id = $1 AND status = 'approved' LIMIT 1",
      [slackId],
    );
    if (!rows[0]) throw new StoreError(404, "not found");
    target = `user:${slackId}`;
  }
  if (!identityReadAllowed(admin.slackId)) throw new StoreError(429, IDENTITY_LIMIT_MESSAGE);
  try {
    await adminStore.log(admin, "identity.read", target, slackId, { via: "web" });
  } catch (err) {
    console.error("couldn't record the identity read:", err?.message ?? err);
    throw new StoreError(503, "couldn't record this access in the activity log, so it was not shown");
  }
  return { slackId, ...(await shippingDetails(slackId)) };
};

function signupQuery(url) {
  const filters = Object.fromEntries(Object.entries(SIGNUP_FILTERS).map(([name, options]) => [name, oneOf(url.searchParams.get(name) ?? "", Object.keys(options))]));
  return {
    q: search(url),
    sort: oneOf(url.searchParams.get("sort") ?? "", Object.keys(SIGNUP_SORTS)) || "joined",
    dir: url.searchParams.get("dir") === "asc" ? "asc" : "desc",
    filters,
    offset: offsetParam(url),
  };
}

function offsetParam(url) {
  const n = Number(url.searchParams.get("offset") ?? 0);
  return Number.isInteger(n) && n >= 0 && n <= 1_000_000 ? n : 0;
}

function rateValue(value, label) {
  const n = typeof value === "string" && value.trim() ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n) || n < MIN_RATE || n > MAX_RATE || Math.round(n * 100) / 100 !== n) {
    throw new BadRequest(`${label} must be between ${MIN_RATE} and ${MAX_RATE} shells per approved hour, with at most 2 decimals`);
  }
  return n;
}

const ratesJson = (r) => ({
  baseRate: r.baseRate,
  updatedAt: r.updatedAt ? new Date(r.updatedAt).toISOString() : null,
});

export async function shopSettings() {
  const [rates, info, prizes] = await Promise.all([getRates(), rateInfo(), listPrizes()]);
  return {
    rates: ratesJson(rates),
    current: info,
    limits: { min: MIN_RATE, max: MAX_RATE },
    prizes: prizes.map(({ slug, name, valueCents }) => ({ slug, name, valueCents })),
  };
}

export async function saveShopSettings(admin, body) {
  requireOwner(admin, "change the shell earn rates");
  const baseRate = rateValue(body.baseRate, "the earn rate");
  if (Object.keys(body).some((key) => key.startsWith("promo"))) throw new BadRequest("there is no event rate, run an event as a challenge");
  const changes = { baseRate };
  const before = ratesJson(await getRates());
  const after = ratesJson(await setRates(changes));
  await adminStore.log(admin, "shop.rates", "shop:rates", null, { before, after });
  return shopSettings();
}

function failure(res, err) {
  if (err instanceof StoreError) return json(res, err.status, { error: err.message });
  if (err?.name === "RateError" || (err?.status === 400 && err?.message)) return json(res, 400, { error: err.message });
  if (/DATABASE_URL/.test(err?.message ?? "")) return json(res, 503, { error: "the database isn't set up on this server" });
  console.error("admin api failed:", err);
  return json(res, 500, { error: "something went wrong" });
}

function adminEndpoint(methods, minRole = "admin") {
  return async (req, res, url) => {
    const user = getSession(req);
    if (!user) return json(res, 401, { error: "log in first" });
    const sessionProblem = staffSessionProblem(user);
    if (sessionProblem) return json(res, sessionProblem.status, { error: sessionProblem.message });
    let role;
    try {
      role = await gateRole(user, minRole);
    } catch (err) {
      return failure(res, err);
    }
    if (!role) return json(res, 404, { error: "not found" });
    const handler = methods[req.method];
    if (!handler) return json(res, 405, { error: "method not allowed" });
    if (req.method === "GET") {
      if (!readLimit(user.slackId)) return json(res, 429, { error: "too many requests, slow down" }, { "retry-after": "60" });
    } else {
      if (!sameOrigin(req)) return json(res, 403, { error: "forbidden" });
      if (!writeLimit(user.slackId)) return json(res, 429, { error: "too many changes, slow down" }, { "retry-after": "60" });
    }
    try {
      return json(res, 200, await handler({ slackId: user.slackId, name: user.name, role }, req, url));
    } catch (err) {
      return failure(res, err);
    }
  };
}

function reviewerEndpoint(methods) {
  return adminEndpoint(methods, "reviewer");
}

function adminGate(handler, limiter, minRole = "admin") {
  return async (req, res, url) => {
    const user = getSession(req);
    if (!user) return json(res, 401, { error: "log in first" });
    const sessionProblem = staffSessionProblem(user);
    if (sessionProblem) return json(res, sessionProblem.status, { error: sessionProblem.message });
    let role;
    try {
      role = await gateRole(user, minRole);
    } catch (err) {
      return failure(res, err);
    }
    if (!role) return json(res, 404, { error: "not found" });
    if (!(limiter ?? (req.method === "GET" ? readLimit : writeLimit))(user.slackId)) return json(res, 429, { error: "too many requests, slow down" }, { "retry-after": "60" });
    return handler(req, res, url, user, role);
  };
}

const unifiedRoutes = Object.fromEntries(
  Object.entries(unifiedAdminRoutes({ requireAdmin: async (req) => { const user = getSession(req); return user && !staffSessionProblem(user) && (await gateRole(user, "admin")) ? user : null; } })).map(([path, handler]) => [path, adminGate(handler)]),
);

const screenshot = adminGate(async (req, res, url, _user, role) => {
  if (req.method !== "GET") return json(res, 405, { error: "method not allowed" });
  try {
    const project = await adminStore.projectForEvidence(idParam(url), { unshipped: role === "admin" });
    if (!project.screenshotUrl) return json(res, 404, { error: "no screenshot" });
    const image = await fetchImage(project.screenshotUrl);
    if (image.error) return json(res, 422, { error: image.error });
    return send(res, 200, image.body, {
      "content-type": image.type,
      "content-disposition": "inline",
      "cache-control": "private, max-age=300",
      "content-security-policy": "default-src 'none'; sandbox",
    });
  } catch (err) {
    return failure(res, err);
  }
}, imageLimit, "reviewer");

const avatar = adminGate(async (req, res, url) => {
  if (req.method !== "GET") return json(res, 405, { error: "method not allowed" });
  const slackId = url.searchParams.get("slackId") ?? "";
  if (!isSlackId(slackId)) return json(res, 400, { error: "slackId is required" });
  return sendAvatar(res, await slackAvatar(slackId));
}, imageLimit, "reviewer");

function adminCsv(handler) {
  return async (req, res, url) => {
    const user = getSession(req);
    if (!user) return json(res, 401, { error: "log in first" });
    const sessionProblem = staffSessionProblem(user);
    if (sessionProblem) return json(res, sessionProblem.status, { error: sessionProblem.message });
    let role;
    try {
      role = await gateRole(user, "admin");
    } catch (err) {
      return failure(res, err);
    }
    if (!role) return json(res, 404, { error: "not found" });
    if (req.method !== "GET") return json(res, 405, { error: "method not allowed" });
    if (!exportLimit(user.slackId)) return json(res, 429, { error: "too many exports, wait a minute" }, { "retry-after": "60" });
    try {
      const { filename, body } = await handler({ slackId: user.slackId, name: user.name }, url);
      return send(res, 200, body, {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="${filename}"`,
        "cache-control": "no-store",
      });
    } catch (err) {
      return failure(res, err);
    }
  };
}

export const adminRoutes = {
  ...unifiedRoutes,
  ...adminPrizeRoutes({ adminEndpoint, readJson }),
  ...adminChallengeRoutes({ adminEndpoint, readJson }),
  "/api/admin/review/screenshot": screenshot,
  "/api/admin/avatar": avatar,
  "/api/admin/me": adminEndpoint(
    {
      GET: async (admin) => {
        const badges = await adminStore.badges();
        return { admin, role: admin.role, owner: isOwner(admin), badges: admin.role === "admin" ? badges : { ...badges, orders: 0 } };
      },
    },
    "reviewer",
  ),
  "/api/admin/system": adminEndpoint({
    GET: () => envReport(),
  }),
  "/api/admin/team": adminEndpoint({
    GET: () => team(),
    POST: async (admin, req) => grantRole(admin, await readJson(req)),
  }),
  "/api/admin/team/remove": adminEndpoint({
    POST: async (admin, req) => removeRole(admin, await readJson(req)),
  }),
  "/api/admin/overview": adminEndpoint({
    GET: (_admin, _req, url) => dashboard(oneOf(url.searchParams.get("range") ?? "", Object.keys(DASHBOARD_RANGES)) || "7d"),
  }),
  "/api/admin/analytics": adminEndpoint({
    GET: (_admin, _req, url) => analytics(oneOf(url.searchParams.get("range") ?? "", Object.keys(RANGES)) || "30d"),
  }),
  "/api/admin/traffic": adminEndpoint({
    GET: (_admin, _req, url) => trafficReport(trafficQuery(url)),
  }),
  "/api/admin/traffic.csv": adminCsv(async (_admin, url) => {
    const table = oneOf(url.searchParams.get("table") ?? "", TRAFFIC_TABLES);
    if (!table) throw new BadRequest("unknown table");
    const query = trafficQuery(url);
    return {
      filename: `tty_${table}_${query.range}_${new Date().toISOString().slice(0, 10)}.csv`,
      body: trafficCsv(await trafficReport(query), table),
    };
  }),
  "/api/admin/liability": adminEndpoint({
    GET: () => liability(),
  }),
  "/api/admin/signups": adminEndpoint({
    GET: (_admin, _req, url) => listSignups(signupQuery(url)),
  }),
  "/api/admin/referrals.csv": adminCsv(async (admin) => ({
    filename: `tty_referrals_${new Date().toISOString().slice(0, 10)}.csv`,
    body: await referralsCsv(admin),
  })),
  "/api/admin/signups.csv": adminCsv(async (admin, url) => ({
    filename: `tty_signups_${new Date().toISOString().slice(0, 10)}.csv`,
    body: await signupsCsv(admin, signupQuery(url)),
  })),
  "/api/admin/shop-settings": adminEndpoint({
    GET: () => shopSettings(),
    POST: async (admin, req) => saveShopSettings(admin, await readJson(req)),
  }),
  "/api/admin/projects": adminEndpoint({
    GET: (_admin, _req, url) => adminStore.listProjects({ status: oneOf(url.searchParams.get("status"), PROJECT_STATUSES), q: search(url), offset: url.searchParams.get("offset") }),
  }),
  "/api/admin/reviews": reviewerEndpoint({
    GET: (admin, _req, url) =>
      adminStore.reviewQueue(admin.slackId, {
        tab: QUEUE_TABS.includes(url.searchParams.get("tab") ?? "") ? url.searchParams.get("tab") : "t1",
        q: search(url),
        flagged: url.searchParams.get("flagged") === "1",
        unclaimed: url.searchParams.get("unclaimed") === "1",
        dm: url.searchParams.get("dm") === "failed" ? "failed" : "",
        offset: offsetParam(url),
      }),
  }),
  "/api/admin/review/claim-next": reviewerEndpoint({
    POST: async (admin, req) => {
      const body = await readJson(req);
      return adminStore.claimNext(admin, body.stage);
    },
  }),
  "/api/admin/review": reviewerEndpoint({
    GET: (admin, _req, url) => adminStore.reviewDetail(admin.slackId, idParam(url), { role: admin.role }),
  }),
  "/api/admin/review/evidence": reviewerEndpoint({
    GET: (admin, _req, url) => evidence(idParam(url), false, admin.role),
    POST: (admin, _req, url) => {
      if (!evidenceLimit(admin.slackId)) throw new StoreError(429, "too many refreshes, wait a minute");
      return evidence(idParam(url), true, admin.role);
    },
  }),
  "/api/admin/review/claim": reviewerEndpoint({
    POST: async (admin, req, url) => {
      const body = await readJson(req);
      return adminStore.claim(admin, idParam(url), { takeover: body.takeover === true, release: body.release === true });
    },
  }),
  "/api/admin/review/allow-reship": adminEndpoint({
    POST: (admin, _req, url) => adminStore.allowReship(admin, idParam(url)),
  }),
  "/api/admin/review/decision": reviewerEndpoint({
    POST: async (admin, req, url) => {
      const body = await readJson(req);
      for (const key of ["noteToMaker", "internalNote", "hackatimeRanges", "technicalNotes", "justification", "deflationReason", "duplicateJustification", "ageJustification", "additionalJustification"]) {
        body[key] = note(body[key]);
      }
      const result = await adminStore.decide(admin, idParam(url), body, { appUrl: process.env.APP_URL || origin(req) });
      if (body.decision === "approved") serverEvent(result.project?.status === "approved" ? "review_approved_t2" : "review_approved_t1");
      return result;
    },
  }),
  "/api/admin/orders": adminEndpoint({
    GET: (_admin, _req, url) =>
      url.searchParams.has("id")
        ? adminStore.orderDetail(idParam(url), { withSecret: true })
        : adminStore.listOrders({ status: oneOf(url.searchParams.get("status"), ORDER_STATUSES), q: search(url), offset: url.searchParams.get("offset") }),
  }),
  "/api/admin/orders/decide": adminEndpoint({
    POST: async (admin, req, url) => {
      const body = await readJson(req);
      return adminStore.decideOrder(admin, idParam(url), String(body.action ?? ""), {
        note: note(body.note),
        fulfilmentNote: typeof body.fulfilmentNote === "string" ? note(body.fulfilmentNote) : undefined,
        appUrl: process.env.APP_URL || origin(req),
      });
    },
  }),
  "/api/admin/fulfilment": adminGate(async (req, res, url, user) => {
    try {
      return json(res, 200, await shippingRoute({ slackId: user.slackId, name: user.name }, req, url), { "cache-control": "no-store" });
    } catch (err) {
      return failure(res, err);
    }
  }, identityLimit),
  "/api/admin/orders/fulfilment": adminEndpoint({
    POST: async (admin, req, url) => adminStore.setFulfilmentNote(admin, idParam(url), note((await readJson(req)).note)),
  }),
  "/api/admin/users/adjust": adminEndpoint({
    POST: async (admin, req, url) => {
      const body = await readJson(req);
      return adminStore.adjustShells(admin, slackParam(url), { amount: body.amount, reason: note(body.reason), kind: body.kind === "correction" ? "correction" : "manual" });
    },
  }),
  "/api/admin/users/ban": adminEndpoint({
    POST: async (admin, req, url) => adminStore.banUser(admin, slackParam(url), note((await readJson(req)).reason)),
  }),
  "/api/admin/users/unban": adminEndpoint({
    POST: async (admin, _req, url) => adminStore.unbanUser(admin, slackParam(url)),
  }),
  "/api/admin/users/flag": adminEndpoint({
    POST: async (admin, req, url) => adminStore.flagUser(admin, slackParam(url), note((await readJson(req)).note)),
  }),
  "/api/admin/users/unflag": adminEndpoint({
    POST: async (admin, _req, url) => adminStore.clearFlag(admin, slackParam(url), idParam(url)),
  }),
  "/api/admin/referral-reward": adminEndpoint({
    GET: async () => ({ ...(await getReferralRewards()), max: MAX_REFERRAL_REWARD }),
    POST: async (admin, req) => {
      const body = await readJson(req);
      const before = await getReferralRewards();
      const after = await setReferralRewards(admin, { active: body.active, passive: body.passive });
      await adminStore.log(admin, "shop.referral_reward", "shop:referral_reward", null, { before, after });
      return { ...after, max: MAX_REFERRAL_REWARD };
    },
  }),
  "/api/admin/users": adminEndpoint({
    GET: (_admin, _req, url) =>
      url.searchParams.has("slackId")
        ? adminStore.userDetail(slackParam(url))
        : adminStore.listUsers({ q: search(url), sort: url.searchParams.get("sort") ?? "", offset: url.searchParams.get("offset") }),
  }),
  "/api/admin/referrals": adminEndpoint({
    GET: (_admin, _req, url) =>
      url.searchParams.has("referrer")
        ? referrerDetail(slackParam(url, "referrer"))
        : referralOverview({ flagged: url.searchParams.get("flagged") === "1", q: search(url), offset: offsetParam(url) }),
  }),
  "/api/admin/activity": adminEndpoint({
    GET: (_admin, _req, url) => {
      const target = url.searchParams.get("target") ?? "";
      return adminStore.activity({ offset: url.searchParams.get("offset"), target: /^(project|order):\d{1,18}$/.test(target) ? target : "" });
    },
  }),
};

export function isAdminPage(pathname) {
  const decoded = normalizedPath(pathname);
  if (decoded === null) return false;
  const bare = decoded.replace(/\.(br|gz)$/, "").replace(/\.html$/, "");
  return bare === "/admin" || bare.startsWith("/admin/");
}

export async function adminPage(req, res, url, serveStatic) {
  const plain = { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" };
  if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, "method not allowed\n", plain);
  const decoded = normalizedPath(url.pathname);
  const asset = ASSET.test(decoded);
  const user = getSession(req);
  if (user && !asset && staffSessionProblem(user)?.status === 503) return send(res, 503, "try again in a moment\n", { ...plain, "retry-after": "5" });
  if (!user || staffSessionProblem(user)) {
    if (asset) return send(res, 404, "not found\n", plain);
    const next = /^\/admin(\/[\w-]+)*\/?$/.test(decoded) ? decoded.replace(/\/$/, "") : "/admin";
    return send(res, 302, "", { location: `/api/auth/login?next=${next}`, "cache-control": "no-store" });
  }
  if (!(await gateRole(user, "reviewer"))) return send(res, 404, "not found\n", plain);
  if (!readLimit(user.slackId)) return send(res, 429, "too many requests\n", { ...plain, "retry-after": "60" });
  return serveStatic(req, res, asset ? decoded : "/admin/index.html");
}

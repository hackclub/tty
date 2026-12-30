import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { DEFAULT_REGION, REGIONS, isRegion } from "../src/lib/regions.mjs";
import { formatShells } from "../src/lib/shells.mjs";
import { llmsTxt, shopCatalogJson } from "../scripts/agent-files.mjs";
import { currentRate, rateInfo } from "./rates.mjs";
import { catalogFor, makerRegion, orderedUnitsBySlug, quoteOrder } from "./prize-store.mjs";
import { sanitize } from "../src/lib/chat-shared.mjs";
import { ACTIVE_REFERRAL_HOURS, appStore, StoreError } from "./app-store.mjs";
import { getReferralRewards } from "./settings.mjs";
import { HackatimeError, assertOwnHackatimeProjects, connectHackatime, hackatimeAuthorizeUrl, hackatimeConfigured, hackatimeConnected, hackatimeHours, hackatimeProjects } from "./hackatime.mjs";
import { markNudgeOpened } from "./hackatime-nudge.mjs";
import { STARTER_SHELLS, rewardStarter, starterPaid, starterPending } from "./starter-shells.mjs";
import { clientIp, cookieHeader, createRateLimiter, expiredCookie, json, origin, readCookie, sameOrigin, send } from "./http.mjs";
import { identityFor, identityProblem, identityStale, identityStatus, regionChangeProblem } from "./identity-store.mjs";
import { adminStore } from "./admin-store.mjs";
import { thesisMode } from "./thesis/mode.mjs";
import { kickThesisShipWorker } from "./thesis/ship-queue.mjs";
import { activeChallenges, runningChallenge } from "./challenges.mjs";
import { forgetGalleryProject } from "./gallery.mjs";
import { BUSY_MESSAGE, cachedInspectRepo, rawFileUrl, repoRecord, shipMessage, shipProblems } from "./repo-host.mjs";

function identityReason(status) {
  if (status.complete && !identityStale(status.checkedAt) && status.verificationStatus === "verified") return null;
  if (status.stored && status.complete && !identityStale(status.checkedAt)) return "unverified";
  return status.stored && status.complete ? "stale" : "missing";
}
import { getSession } from "./session.mjs";
import { serverEvent } from "./traffic.mjs";
import { screenshotUrlProblem, unifiedConfig, unifiedPushFor } from "./unified.mjs";

const ACCOUNT_ROOT = "/me";
export const isAccountPage = (path) => path === ACCOUNT_ROOT || path.startsWith(`${ACCOUNT_ROOT}/`);
export const MOVED_PAGES = new Map([
  ["/projects", "/me/projects"],
  ["/shop", "/me/shop"],
  ["/refer", "/me/refer"],
  ["/privacy", "https://hackclub.com/privacy-and-terms"],
  ["/terms", "https://hackclub.com/privacy-and-terms"],
]);

const MAX_BODY = 16 * 1024;
const DEMO_REQUIRED = "add a playable link before shipping it: a release page, install instructions or a web demo all count";
const HACKATIME_REQUIRED = "pick the Hackatime project you tracked this in before shipping it";
const UPDATE_HACKATIME_REQUIRED = "this project lists no Hackatime project, so new hours can't be counted. ask in #tty to get one added";
export const MIN_UPDATE_HOURS = 2;
export const MIN_SHIP_HOURS = 2;

export function shipHoursProblem(totalSeconds) {
  const tracked = Math.floor(totalSeconds / 360) / 10;
  return tracked < MIN_SHIP_HOURS ? `you need at least ${MIN_SHIP_HOURS} hours tracked on Hackatime to ship a project, you have ${tracked} so far` : null;
}
const UNSENT_PUSH = new Set(["pending", "sending", "failed"]);
const writeLimit = createRateLimiter({ limit: 60, windowMs: 60_000 });
const hackatimeLimit = createRateLimiter({ limit: 20, windowMs: 60_000 });
export const SHIP_ATTEMPTS_PER_MINUTE = 5;
let shipAttemptLimit = createRateLimiter({ limit: SHIP_ATTEMPTS_PER_MINUTE, windowMs: 60_000 });

export const resetShipAttempts = () => {
  shipAttemptLimit = createRateLimiter({ limit: SHIP_ATTEMPTS_PER_MINUTE, windowMs: 60_000 });
};

class BadRequest extends StoreError {
  constructor(message) {
    super(400, message);
  }
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    if (!String(req.headers["content-type"] ?? "").startsWith("application/json")) return reject(new BadRequest("expected a JSON body"));
    let size = 0;
    let tooLarge = false;
    const chunks = [];
    req.on("data", (chunk) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > MAX_BODY) {
        tooLarge = true;
        chunks.length = 0;
        reject(new StoreError(413, "request body too large"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (tooLarge) return;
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

function text(value, max, label, { required = false, multiline = false } = {}) {
  const raw = typeof value === "string" ? value : "";
  const clean = multiline
    ? raw
        .split(/\r\n?|\n/)
        .map(sanitize)
        .join("\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim()
    : sanitize(raw).trim();
  if (required && !clean) throw new BadRequest(`${label} is required`);
  if (clean.length > max) throw new BadRequest(`${label} must be at most ${max} characters`);
  return clean;
}

function link(value, label) {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) return "";
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new BadRequest(`${label} must be a full URL`);
  }
  if (!["http:", "https:"].includes(url.protocol) || raw.length > 300) throw new BadRequest(`${label} must be an http(s) URL under 300 characters`);
  return url.href;
}

function hackatimeNames(value) {
  const list = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : [];
  const names = [...new Set(list.map((name) => text(name, 80, "Hackatime project name")).filter(Boolean))];
  if (names.length > 10) throw new BadRequest("list at most 10 Hackatime projects");
  return names;
}

function aiFields(body) {
  if (typeof body.usedAi !== "boolean") throw new BadRequest("say whether you used AI to build this");
  return { usedAi: body.usedAi, aiUsage: body.usedAi ? text(body.aiUsage, 500, "how you used AI", { required: true, multiline: true }) : "" };
}

function screenshotLink(value) {
  const url = rawFileUrl(link(value, "screenshot"));
  const problem = url && screenshotUrlProblem(url);
  if (problem) throw new BadRequest(problem);
  return url;
}

function challengeSlug(value) {
  const slug = typeof value === "string" ? value.trim() : "";
  if (slug && (slug.length > 60 || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug))) throw new BadRequest("that challenge doesn't exist");
  return slug;
}

async function assertChallenge(slug, kept) {
  if (!slug || slug === kept) return;
  if (!(await runningChallenge(await appStore.db(), slug))) throw new BadRequest("that challenge isn't running right now");
}

function projectFields(body) {
  return {
    challengeSlug: challengeSlug(body.challengeSlug),
    name: text(body.name, 80, "name", { required: true }),
    description: text(body.description, 1000, "description", { multiline: true }),
    codeUrl: link(body.codeUrl, "code URL"),
    demoUrl: link(body.demoUrl, "demo URL"),
    hackatimeProjects: hackatimeNames(body.hackatimeProjects),
    screenshotUrl: screenshotLink(body.screenshotUrl),
    showInGallery: body.showInGallery !== false,
    ...aiFields(body),
  };
}

async function startState(user, projects) {
  if (!hackatimeConfigured() || !projects.every((p) => p.status === "building" && !p.isUpdate)) return null;
  const [linked, paid] = await Promise.all([hackatimeConnected(user.slackId), starterPaid(user.slackId)]);
  return { linked, paid, shells: STARTER_SHELLS, minHours: MIN_SHIP_HOURS };
}

function idParam(url) {
  const id = url.searchParams.get("id") ?? "";
  if (!/^[1-9]\d{0,17}$/.test(id)) throw new BadRequest("missing or invalid id");
  return id;
}

function referralLink(req, code) {
  return `${process.env.APP_URL || origin(req)}/?ref=${code}`;
}

function failure(res, err) {
  if (err instanceof StoreError) return json(res, err.status, { error: err.message });
  if (err instanceof HackatimeError) return json(res, err.status, { error: err.message, reason: err.reason });
  if (/DATABASE_URL/.test(err?.message ?? "")) return json(res, 503, { error: "the database isn't set up on this server" });
  console.error("app api failed:", err);
  return json(res, 500, { error: "something went wrong" });
}

function endpoint(methods) {
  return async (req, res, url) => {
    const handler = methods[req.method];
    if (!handler) return json(res, 405, { error: "method not allowed" });
    const user = getSession(req);
    if (!user) return json(res, 401, { error: "log in first" });
    if (req.method !== "GET") {
      if (!sameOrigin(req)) return json(res, 403, { error: "forbidden" });
      if (!writeLimit(user.slackId)) return json(res, 429, { error: "too many changes, slow down" }, { "retry-after": "60" });
    }
    try {
      return json(res, 200, await handler(user, req, url));
    } catch (err) {
      return failure(res, err);
    }
  };
}

const hackatimeRedirectUri = (req) => `${process.env.APP_URL || origin(req)}/api/hackatime/callback`;

function accountPath(value) {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//")) return "/me/projects";
  const url = new URL(value, "http://tty.invalid");
  return isAccountPage(url.pathname) ? `${url.pathname}${url.search}` : "/me/projects";
}

function backTo(res, next, result, cookie) {
  const target = new URL(next, "http://tty.invalid");
  target.searchParams.set("hackatime", result);
  send(res, 303, "", {
    location: `${target.pathname}${target.search}`,
    "cache-control": "no-store",
    ...(cookie && { "set-cookie": cookie }),
  });
}

function guardHackatimeRoute(req, res, afterLogin = "/me/projects") {
  if (req.method !== "GET") return void json(res, 405, { error: "method not allowed" });
  if (!hackatimeLimit(clientIp(req))) return void send(res, 429, "too many attempts, wait a minute and try again", { "content-type": "text/plain; charset=utf-8", "retry-after": "60" });
  const user = getSession(req);
  if (!user) return void send(res, 303, "", { location: `/api/auth/login?next=${afterLogin}`, "cache-control": "no-store" });
  return user;
}

function hackatimeConnect(req, res, url) {
  const user = guardHackatimeRoute(req, res, "/api/hackatime/connect");
  if (!user) return;
  void markNudgeOpened(user.slackId);
  const next = accountPath(url.searchParams.get("next"));
  if (!hackatimeConfigured()) return backTo(res, next, "unavailable");
  const state = randomBytes(24).toString("base64url");
  const value = [state, Buffer.from(user.slackId).toString("base64url"), Buffer.from(next).toString("base64url")].join(".");
  send(res, 303, "", {
    location: hackatimeAuthorizeUrl({ state, redirectUri: hackatimeRedirectUri(req) }),
    "cache-control": "no-store",
    "set-cookie": cookieHeader("hackatimeState", value, 600),
  });
}

async function hackatimeCallback(req, res, url) {
  const user = guardHackatimeRoute(req, res);
  if (!user) return;
  const [state, slackId, next] = (readCookie(req, "hackatimeState") ?? "").split(".");
  const decode = (part) => Buffer.from(part ?? "", "base64url").toString("utf8");
  const target = accountPath(decode(next));
  const clear = expiredCookie("hackatimeState");
  if (!state || state !== url.searchParams.get("state") || decode(slackId) !== user.slackId) return backTo(res, target, "expired", clear);
  if (url.searchParams.get("error")) return backTo(res, target, "denied", clear);
  const code = url.searchParams.get("code");
  if (!code) return backTo(res, target, "failed", clear);
  try {
    await connectHackatime(user.slackId, { code, redirectUri: hackatimeRedirectUri(req) });
    serverEvent("hackatime_connected");
    return backTo(res, target, (await rewardStarter(user.slackId)) ? "rewarded" : (await starterPending(user.slackId)) ? "next" : "connected", clear);
  } catch (err) {
    console.error("hackatime connect failed:", err instanceof HackatimeError ? `${err.reason}: ${err.message}` : err?.message);
    if (err instanceof HackatimeError && ["mismatch", "no_slack", "taken"].includes(err.reason)) return backTo(res, target, err.reason, clear);
    return backTo(res, target, "failed", clear);
  }
}

const siteOrigin = () => new URL(process.env.APP_URL || "https://tty.hackclub.com").origin;
const GUIDES_FILE = new URL("../dist/guides.json", import.meta.url);
const PUBLIC_CACHE = { "cache-control": "public, max-age=60" };

function publicGet(handler) {
  return async (req, res, url) => {
    if (req.method !== "GET" && req.method !== "HEAD") return json(res, 405, { error: "method not allowed" });
    try {
      return await handler(req, res, url);
    } catch (err) {
      return failure(res, err);
    }
  };
}

async function shipChecks(project, { enforce, slackId }) {
  if (slackId && !shipAttemptLimit(slackId)) throw new StoreError(429, "too many ship attempts, try again in a minute");
  const result = await cachedInspectRepo(project.codeUrl);
  const problems = shipProblems(result);
  if (enforce && problems.busy) throw new StoreError(429, BUSY_MESSAGE);
  if (enforce && problems.refuse.length) throw new StoreError(409, shipMessage(problems.refuse));
  return {
    pin: result.state === "ok" && result.sha ? { sha: result.sha, branch: result.branch, url: result.url } : null,
    repoCheck: repoRecord(result, problems),
  };
}

async function claimedHoursFor(user, project, { since = 0, fresh = false } = {}) {
  if (user.dev || user.slackId.startsWith("UFAKE") || !hackatimeConfigured() || !project.hackatimeProjects.length) return null;
  try {
    const found = await hackatimeHours(user.slackId, project.hackatimeProjects, { fresh });
    return Math.round(Math.max(0, found.totalSeconds / 3600 - since) * 100) / 100;
  } catch {
    return null;
  }
}

const shopRate = publicGet(async (_req, res) => json(res, 200, await rateInfo(), PUBLIC_CACHE));

function regionParam(url) {
  const value = (url.searchParams.get("region") ?? "").toLowerCase();
  if (!value) return DEFAULT_REGION;
  if (!isRegion(value)) throw new BadRequest(`region must be one of ${REGIONS.map((r) => r.code).join(", ")}`);
  return value;
}

const shopCatalog = publicGet(async (_req, res, url) => {
  const region = regionParam(url);
  const [prizes, rate] = await Promise.all([catalogFor(region), rateInfo()]);
  return json(res, 200, { region, regions: REGIONS, prizes, rate }, PUBLIC_CACHE);
});

const shopJson = publicGet(async (_req, res, url) => {
  const rate = await rateInfo();
  const region = regionParam(url);
  send(res, 200, `${JSON.stringify(shopCatalogJson({ origin: siteOrigin(), catalog: await catalogFor(region), rate, region }), null, 2)}\n`, {
    "content-type": "application/json; charset=utf-8",
    ...PUBLIC_CACHE,
  });
});

const llms = publicGet(async (_req, res) => {
  const guides = JSON.parse(await readFile(GUIDES_FILE, "utf8").catch(() => "[]"));
  const rate = await rateInfo();
  send(res, 200, llmsTxt({ origin: siteOrigin(), catalog: await catalogFor(DEFAULT_REGION), guides, rate }), { "content-type": "text/plain; charset=utf-8", ...PUBLIC_CACHE });
});

export const appRoutes = {
  "/api/challenges": publicGet(async (_req, res) => json(res, 200, { challenges: await activeChallenges() }, PUBLIC_CACHE)),
  "/api/shop/rate": shopRate,
  "/api/shop/catalog": shopCatalog,
  "/shop/public.json": shopJson,
  "/llms.txt": llms,
  "/api/account": endpoint({
    GET: async (user) => ({
      user: { name: user.name, slackId: user.slackId, ...(user.dev && { dev: true }) },
      ...(await appStore.account(user.slackId)),
      ...(await identityStatus(user.slackId).then((status) => ({ identityComplete: status.complete, identityReason: identityReason(status) }))),
    }),
  }),
  "/api/projects": endpoint({
    GET: async (user) => {
      const [projects, status, challenges] = await Promise.all([
        appStore.listProjects(user.slackId),
        adminStore.queueStatus(user.slackId).catch(() => ({ projects: {}, queue: null })),
        activeChallenges().catch(() => []),
      ]);
      return { projects: projects.map((p) => ({ ...p, queue: status.projects[p.id] ?? null })), queue: status.queue, challenges, hackatimeRequired: hackatimeConfigured(), start: await startState(user, projects) };
    },
    POST: async (user, req) => {
      const fields = projectFields(await readJson(req));
      await assertChallenge(fields.challengeSlug, null);
      await assertOwnHackatimeProjects(user.slackId, fields.hackatimeProjects);
      const project = await appStore.createProject(user.slackId, fields);
      serverEvent("project_created");
      return { project, ...((await rewardStarter(user.slackId)) && { starterShells: STARTER_SHELLS }) };
    },
    PUT: async (user, req, url) => {
      const fields = projectFields(await readJson(req));
      const kept = (await appStore.listProjects(user.slackId)).find((p) => p.id === idParam(url))?.challengeSlug ?? null;
      await assertChallenge(fields.challengeSlug, kept);
      await assertOwnHackatimeProjects(user.slackId, fields.hackatimeProjects);
      return { project: await appStore.updateProject(user.slackId, idParam(url), fields) };
    },
    DELETE: async (user, _req, url) => {
      await appStore.deleteProject(user.slackId, idParam(url));
      return { ok: true };
    },
  }),
  "/api/projects/start": endpoint({
    POST: async (user, req) => {
      const { name } = await readJson(req);
      const project = await appStore.createProject(user.slackId, { name: text(name, 80, "name", { required: true }), description: "", codeUrl: "", demoUrl: "", hackatimeProjects: [], usedAi: null, aiUsage: "" });
      serverEvent("project_created");
      return { project, ...((await rewardStarter(user.slackId)) && { starterShells: STARTER_SHELLS }) };
    },
  }),
  "/api/projects/track": endpoint({
    POST: async (user, req, url) => {
      const hackatimeProjects = hackatimeNames([(await readJson(req)).name]);
      if (!hackatimeProjects.length) throw new BadRequest("pick a Hackatime project");
      const project = (await appStore.listProjects(user.slackId)).find((p) => p.id === idParam(url));
      if (!project) throw new StoreError(404, "that project doesn't exist");
      await assertOwnHackatimeProjects(user.slackId, hackatimeProjects);
      return { project: await appStore.updateProject(user.slackId, project.id, { ...project, hackatimeProjects }) };
    },
  }),
  "/api/projects/update": endpoint({
    POST: async (user, req, url) => {
      const body = await readJson(req);
      const note = text(body.note, 500, "what changed", { required: true, multiline: true });
      if (note.length < 20) throw new BadRequest("say what changed in at least 20 characters");
      const id = idParam(url);
      const project = (await appStore.listProjects(user.slackId)).find((p) => p.id === id);
      if (!project) throw new StoreError(404, "that project doesn't exist");
      if (project.status !== "approved" || project.isUpdate) throw new StoreError(409, "only an approved project can get an update");
      if (hackatimeConfigured() && !(await hackatimeConnected(user.slackId))) throw new StoreError(409, "connect your Hackatime account before shipping");
      if (hackatimeConfigured() && !project.hackatimeProjects.length) throw new StoreError(409, UPDATE_HACKATIME_REQUIRED);
      await assertOwnHackatimeProjects(user.slackId, project.hackatimeProjects, { shipping: true });
      const identityMissing = user.dev ? null : await identityProblem(user.slackId, { requireVerified: true });
      if (identityMissing) throw new StoreError(409, identityMissing);
      const push = await unifiedPushFor(id).catch(() => null);
      if (push && UNSENT_PUSH.has(push.status) && unifiedConfig().sync) throw new StoreError(409, "your last approval is still being sent to Hack Club, try again in a few minutes");
      if (hackatimeConfigured() && !user.dev && !user.slackId.startsWith("UFAKE") && project.hackatimeProjects.length) {
        const found = await hackatimeHours(user.slackId, project.hackatimeProjects, { fresh: true });
        const fresh = Math.round((found.totalSeconds / 3600 - project.trackedBaselineHours) * 10) / 10;
        if (fresh < MIN_UPDATE_HOURS) throw new StoreError(409, `you need at least ${MIN_UPDATE_HOURS} new hours tracked on Hackatime since your last approval to ship an update, you have ${Math.max(0, fresh)} so far`);
      }
      const shipped = await appStore.shipUpdate(
        user.slackId,
        id,
        note,
        {
          ...(await shipChecks(project, { enforce: false, slackId: user.slackId })),
          claimedHours: await claimedHoursFor(user, project, { since: project.trackedBaselineHours, fresh: true }),
          shellRate: await currentRate(),
        },
        { codeUrl: project.codeUrl, updatedAt: project.updatedAt },
      );
      if (thesisMode()) void kickThesisShipWorker();
      serverEvent("project_shipped");
      return { project: shipped };
    },
  }),
  "/api/projects/status": endpoint({
    POST: async (user, req, url) => {
      const { status } = await readJson(req);
      if (status !== "submitted") throw new BadRequest("you can only ship a project, a reviewer moves it out of review");
      const id = idParam(url);
      if (hackatimeConfigured() && !(await hackatimeConnected(user.slackId))) throw new StoreError(409, "connect your Hackatime account before shipping");
      const project = (await appStore.listProjects(user.slackId)).find((p) => p.id === id);
      if (!project) throw new StoreError(404, "that project doesn't exist");
      if (hackatimeConfigured() && !project.hackatimeProjects.length) throw new StoreError(409, HACKATIME_REQUIRED);
      await assertOwnHackatimeProjects(user.slackId, project.hackatimeProjects, { shipping: true });
      if (!project.screenshotUrl) throw new StoreError(409, "add a screenshot of the app before shipping it");
      if (!project.demoUrl) throw new StoreError(409, DEMO_REQUIRED);
      if (hackatimeConfigured() && !user.dev && !user.slackId.startsWith("UFAKE") && project.status === "building" && !project.isUpdate) {
        const problem = shipHoursProblem((await hackatimeHours(user.slackId, project.hackatimeProjects, { fresh: true })).totalSeconds);
        if (problem) throw new StoreError(409, problem);
      }
      const identityMissing = user.dev ? null : await identityProblem(user.slackId, { requireVerified: true });
      if (identityMissing) throw new StoreError(409, identityMissing);
      const checks = await shipChecks(project, { enforce: true, slackId: user.slackId });
      const challenge = project.challengeSlug ? await runningChallenge(await appStore.db(), project.challengeSlug) : null;
      const shipped = await appStore.setProjectStatus(
        user.slackId,
        id,
        status,
        {
          ...checks,
          claimedHours: await claimedHoursFor(user, project, { since: project.isUpdate ? project.trackedBaselineHours : 0 }),
          challengeMultiplier: challenge?.multiplier ?? null,
          shellRate: await currentRate(),
        },
        { codeUrl: project.codeUrl, updatedAt: project.updatedAt },
      );
      if (thesisMode()) void kickThesisShipWorker();
      serverEvent("project_shipped");
      return { project: shipped, challenge: project.challengeSlug ? { slug: project.challengeSlug, applied: Boolean(challenge) } : null };
    },
  }),
  "/api/projects/gallery": endpoint({
    POST: async (user, req, url) => {
      const { show } = await readJson(req);
      if (typeof show !== "boolean") throw new BadRequest("say whether to show the project in the gallery");
      const project = await appStore.setGalleryVisibility(user.slackId, idParam(url), show);
      forgetGalleryProject(project.id);
      return { project };
    },
  }),
  "/api/shop": endpoint({
    GET: async (user) => {
      const region = await makerRegion(user);
      const [balance, orders, rate, prizes, ordered, adjustments] = await Promise.all([
        appStore.balance(user.slackId),
        appStore.listOrders(user.slackId),
        rateInfo(),
        catalogFor(region),
        orderedUnitsBySlug(user.slackId),
        appStore.listAdjustments(user.slackId),
      ]);
      return { prizes: prizes.map((prize) => ({ ...prize, ordered: ordered[prize.slug] ?? 0 })), region, regions: REGIONS, balance, adjustments, orders, rate };
    },
  }),
  "/api/orders": endpoint({
    POST: async (user, req) => {
      const body = await readJson(req);
      const quantity = body.quantity === undefined ? 1 : body.quantity;
      if (typeof body.prize !== "string") throw new BadRequest("unknown prize");
      const identityMissing = user.dev ? null : await identityProblem(user.slackId);
      if (identityMissing) throw new StoreError(409, identityMissing);
      const regionLocked = user.dev ? null : await regionChangeProblem(user.slackId);
      if (regionLocked) throw new StoreError(409, regionLocked);
      const quote = await quoteOrder(user, body.prize, quantity);
      const shipCountry = user.dev ? null : ((await identityFor(user.slackId).catch(() => null))?.country ?? null);
      const quoted = Number(body.quoted);
      if (body.quoted !== undefined && (!Number.isFinite(quoted) || Math.round(quoted * 100) < Math.round(quote.shells * 100))) {
        throw new StoreError(409, `the price changed to ${formatShells(quote.shells)}, check it and order again`);
      }
      try {
        const placed = await appStore.placeOrder(user.slackId, {
          prize: quote.prize.slug,
          prizeName: quote.prize.name,
          quantity,
          shells: quote.shells,
          rate: quote.rate,
          valueCents: quote.valueCents,
          region: quote.region,
          shipCountry,
          personLimit: quote.prize.personLimit,
        });
        serverEvent("order_placed");
        return placed;
      } catch (err) {
        if (err instanceof StoreError && err.status === 409 && /more of this|reached the limit/.test(err.message)) serverEvent("order_limit_hit");
        throw err;
      }
    },
  }),
  "/api/orders/cancel": endpoint({
    POST: async (user, _req, url) => ({ order: await appStore.cancelOrder(user.slackId, idParam(url)), balance: await appStore.balance(user.slackId) }),
  }),
  "/api/refer": endpoint({
    GET: async (user, req) => {
      const [code, referrals, rewards, earned] = await Promise.all([appStore.referralCode(user.slackId), appStore.listReferrals(user.slackId), getReferralRewards(), appStore.referralEarned(user.slackId)]);
      const active = referrals.filter((r) => r.active).length;
      return {
        code,
        link: referralLink(req, code),
        activeHours: ACTIVE_REFERRAL_HOURS,
        referrals,
        counts: { active, passive: referrals.length - active },
        rewards: { ...(rewards.active > 0 && { active: rewards.active }), ...(rewards.passive > 0 && { passive: rewards.passive }) },
        earned,
      };
    },
  }),
  "/api/hackatime/projects": endpoint({
    GET: (user) => hackatimeProjects(user.slackId),
  }),
  "/api/hackatime/connect": hackatimeConnect,
  "/api/hackatime/callback": hackatimeCallback,
};

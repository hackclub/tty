import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createReadStream, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, watch, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { randomBytes, timingSafeEqual } from "node:crypto";
import path from "node:path";
import { createChat } from "./server/chat.mjs";
import { authPage, authPageHeaders } from "./server/auth-page.mjs";
import { baseUrl, clientIp, cookieHeader, createRateLimiter, expiredCookie, html, json, normalizedPath, origin, readCookie, sameOrigin, send, withSecurityHeaders } from "./server/http.mjs";
import { HCA, SCOPES, exchangeCode, hcaConfig, redirectUri, userInfo } from "./server/hca.mjs";
import { clearSession, getSession, isBannedNow, isLocalRequest, setSession, tokenFromRequest } from "./server/session.mjs";
import { refreshRevokedSessions, revokeSession } from "./server/revoked-sessions.mjs";
import { verifySession } from "./src/lib/session-token.mjs";
import { bulletinChannel, inviteToBulletin, inviteToChannel, isSlackId, slackConfig } from "./server/slack-invite.mjs";
import { rsvpStore } from "./server/rsvp-store.mjs";
import { PLACEHOLDER_NAME, nameForLogin, overrideName, sendAvatar, slackAvatar, startNameRefresh } from "./server/slack-profile.mjs";
import { appStore, REFERRAL_CODE } from "./server/app-store.mjs";
import { campaignRoutes } from "./server/campaign-optout.mjs";
import { MOVED_PAGES, appRoutes, isAccountPage } from "./server/app-api.mjs";
import { adminPage, adminRoutes, isAdminPage, notAdmin } from "./server/admin-api.mjs";
import { mcpRoutes } from "./server/mcp/routes.mjs";
import { isThesisPath, thesisAdminHandler } from "./server/thesis/admin-api.mjs";
import { thesisRoutes } from "./server/thesis/webhook.mjs";
import { startThesisShipWorker } from "./server/thesis/ship-queue.mjs";
import { startThesisStatusSync } from "./server/thesis/status-sync.mjs";
import { thesisRoutes as thesisHoursRoutes } from "./server/thesis-hours.mjs";
import { galleryRoutes } from "./server/gallery.mjs";
import { refreshIdentity } from "./server/identity-store.mjs";
import { rewardPassiveReferralOnLogin } from "./server/referral-rewards.mjs";
import { refreshBans } from "./server/bans.mjs";
import { startUnifiedWorker } from "./server/unified.mjs";
import { startMailingListWorker } from "./server/mailing-list.mjs";
import { checkHackatimeStartDate } from "./server/hackatime.mjs";
import { assertSecureForProduction, report as envReport, summary as envSummary } from "./server/env-check.mjs";
import { createBeacon, createReferralVisits, serverEvent, startTrafficJob } from "./server/traffic.mjs";
import { gatedLogin, sourceFromCookie, sourceFromLogin } from "./server/signup-source.mjs";
import { utmValue } from "./src/lib/visit-source.mjs";

const dist = fileURLToPath(new URL("./dist/", import.meta.url));
const port = Number(process.env.PORT ?? 3000);
const dev = process.env.NODE_ENV !== "production";
const host = process.env.HOST || (dev ? "127.0.0.1" : undefined);
const authLimit = createRateLimiter({ limit: 20, windowMs: 60_000 });
const LEGACY_SUBMIT = "/submit";
const configuredAppUrl = (process.env.APP_URL ?? "").trim();

if (URL.canParse(configuredAppUrl) && /^https?:$/.test(new URL(configuredAppUrl).protocol)) process.env.APP_URL = new URL(configuredAppUrl).origin;
if (!dev && !process.env.APP_URL) throw new Error("APP_URL must be set in production");
checkHackatimeStartDate();
assertSecureForProduction();
envReport().then(
  (result) => envSummary(result).forEach((line) => console.log(line)),
  () => console.warn("env: couldn't run the environment check"),
);

const runBuild = promisify(execFile);
const stagingDir = fileURLToPath(new URL("./.dist-next/", import.meta.url));
const retiredDir = fileURLToPath(new URL("./.dist-old/", import.meta.url));
const buildFailedPage = "<!doctype html><meta charset=utf-8><title>build failed</title><body style=\"font:16px monospace;padding:2em\">build failed, see terminal</body>\n";

async function devBuild() {
  rmSync(stagingDir, { recursive: true, force: true });
  await runBuild(process.execPath, [fileURLToPath(new URL("./scripts/client-build.mjs", import.meta.url))], {
    env: { ...process.env, TTY_DIST_DIR: stagingDir },
    maxBuffer: 64 * 1024 * 1024,
  });
  rmSync(retiredDir, { recursive: true, force: true });
  if (existsSync(dist)) renameSync(dist, retiredDir);
  renameSync(stagingDir, dist);
  rmSync(retiredDir, { recursive: true, force: true });
}

if (dev) {
  try {
    await devBuild();
  } catch (err) {
    console.error("client build failed, serving the last good dist until the next change:", err.stderr || err);
    if (!existsSync(dist)) {
      mkdirSync(dist, { recursive: true });
      writeFileSync(path.join(dist, "index.html"), buildFailedPage);
      writeFileSync(path.join(dist, "terminal.html"), buildFailedPage);
    }
  }
} else if (!existsSync(path.join(dist, "terminal.html"))) await (await import("./scripts/client-build.mjs")).buildClient();

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".wasm": "application/wasm",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
};

const RELOAD_TAG = `<script type="module" src="/__reload.js"></script>`;
const RELOAD_CLIENT = `let opened = false;
const events = new EventSource("/__reload");
events.addEventListener("reload", () => location.reload());
events.addEventListener("open", () => {
  if (opened) location.reload();
  opened = true;
});
`;
const reloadClients = new Set();
function reloadStream(req, res) {
  res.writeHead(200, withSecurityHeaders({ "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" }));
  res.write(": connected\n\n");
  reloadClients.add(res);
  req.on("close", () => reloadClients.delete(res));
}

function reloadPages() {
  for (const client of reloadClients) client.write("event: reload\ndata: \n\n");
}

const AUTH_COOKIE_MAX_AGE_S = 600;

function safeNext(value) {
  if (typeof value !== "string" || value.length > 200) return null;
  const match = /^(\/[\w\-./]*)(\?[\w\-=&]*)?$/.exec(value);
  if (!match || match[1].includes("//") || match[1].split("/").some((segment) => segment === "." || segment === "..")) return null;
  return value;
}

function page(res, title, detail, ok, status = ok ? 200 : 400, next = null) {
  const headers = { ...authPageHeaders, "cache-control": "no-store" };
  if (next) headers["set-cookie"] = expiredCookie("next");
  return html(res, status, authPage(title, detail, ok, { next }), headers);
}

const distReal = realpathSync(dist);

function contained(candidate) {
  try {
    const real = realpathSync(candidate);
    if (!real.startsWith(distReal + path.sep) || !statSync(real).isFile()) return null;
    return real;
  } catch {
    return null;
  }
}

function isAdminPath(pathname) {
  const bare = normalizedPath(pathname)?.replace(/\.(br|gz)$/, "").replace(/\.html$/, "");
  return bare === "/admin" || bare?.startsWith("/admin/") === true;
}

const GATED_DIRS = new Set(["admin", "me"]);

async function serveStatic(req, res, pathname, gate = null) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return send(res, 400, "bad request\n", { "content-type": "text/plain" });
  }
  if (decoded.includes("\0") || decoded.includes("\\")) return send(res, 400, "bad request\n", { "content-type": "text/plain" });
  let rel = normalizedPath(pathname);
  if (rel === "" || rel.endsWith("/")) rel += "index.html";
  else if (!path.extname(rel)) rel += existsSync(path.join(dist, rel)) ? "/index.html" : ".html";

  const lexical = path.resolve(distReal, "." + rel);
  if (!lexical.startsWith(distReal)) return send(res, 403, "forbidden\n", { "content-type": "text/plain" });

  const filePath = contained(lexical);
  if (!filePath) return send(res, 404, "not found\n", { "content-type": "text/plain" });
  const top = path.relative(distReal, filePath).split(path.sep)[0];
  if (GATED_DIRS.has(top) && top !== gate) return send(res, 404, "not found\n", { "content-type": "text/plain" });
  const stat = statSync(filePath);
  if (dev && filePath.endsWith(".html")) {
    const markup = readFileSync(filePath, "utf8");
    const body = isLocalRequest(req) ? markup.replace("</body>", `${RELOAD_TAG}\n</body>`) : markup;
    return send(res, 200, req.method === "HEAD" ? "" : body, { "content-type": TYPES[".html"], "cache-control": "no-store" });
  }

  let file = filePath;
  let encoding = "";
  let encoded = null;
  const accept = req.headers["accept-encoding"] ?? "";
  if (/\bbr\b/.test(accept) && (encoded = contained(filePath + ".br"))) {
    file = encoded;
    encoding = "br";
  } else if (/\bgzip\b/.test(accept) && (encoded = contained(filePath + ".gz"))) {
    file = encoded;
    encoding = "gzip";
  }

  const ext = path.extname(filePath).toLowerCase();
  const etag = `W/"${stat.size.toString(16)}-${stat.mtimeMs.toString(16)}"`;
  const headers = {
    "content-type": TYPES[ext] ?? "application/octet-stream",
    "content-length": encoding ? statSync(file).size : stat.size,
    "cache-control": dev
      ? "no-store"
      : pathname.startsWith("/chunks/")
        ? "public, max-age=31536000, immutable"
        : ext === ".wasm"
          ? "public, max-age=0, stale-while-revalidate=31536000"
          : /\.(html|js|json|txt|xml)$/.test(filePath) || pathname === "/ico.png" || pathname === "/favicon.ico"
            ? "no-cache"
            : "public, max-age=31536000, immutable",
    etag,
  };
  if (encoding) {
    headers["content-encoding"] = encoding;
    headers.vary = "Accept-Encoding";
  }
  if (req.headers["if-none-match"] === etag) {
    res.writeHead(304, withSecurityHeaders({ etag, "cache-control": headers["cache-control"], ...(headers.vary && { vary: headers.vary }) }));
    return res.end();
  }
  res.writeHead(200, withSecurityHeaders(headers));
  if (req.method === "HEAD") return res.end();
  createReadStream(file)
    .on("error", (err) => {
      console.error("static read failed:", err.message);
      res.destroy();
    })
    .pipe(res);
}

function login(req, res, url) {
  let clientId;
  try {
    clientId = hcaConfig().clientId;
  } catch (err) {
    console.error("login unavailable:", err);
    return html(res, 500, authPage("login isn't set up on this server", "ask the site owner to configure Hack Club Auth.", false), {
      ...authPageHeaders,
      "cache-control": "no-store",
    });
  }

  const state = randomBytes(16).toString("base64url");
  const next = safeNext(url.searchParams.get("next"));
  const source = sourceFromLogin(req, url.searchParams);
  const target = new URL(`${HCA}/oauth/authorize`);
  target.searchParams.set("client_id", clientId);
  target.searchParams.set("redirect_uri", redirectUri(origin(req)));
  target.searchParams.set("response_type", "code");
  target.searchParams.set("scope", SCOPES);
  target.searchParams.set("state", state);

  send(res, 307, "", {
    location: target.toString(),
    "cache-control": "no-store",
    "set-cookie": [
      cookieHeader("oauthState", state, AUTH_COOKIE_MAX_AGE_S),
      next ? cookieHeader("next", next, AUTH_COOKIE_MAX_AGE_S) : expiredCookie("next"),
      source ? cookieHeader("source", source, AUTH_COOKIE_MAX_AGE_S) : expiredCookie("source"),
    ],
  });
}

const PENDING_TTL_MS = 2 * 60_000;
const pendingSlack = new Map();

function slackNowHasNoName(signup, stored) {
  return signup.nameSource === "placeholder" && stored?.name !== PLACEHOLDER_NAME && overrideName(signup.slackId) === PLACEHOLDER_NAME;
}

async function recordSignup(signup, ref) {
  try {
    const { rsvp, created } = await rsvpStore.add(signup);
    if (!created && signup.nameSource === "slack") await rsvpStore.setSlackName(signup.slackId, signup.name);
    if (!created && slackNowHasNoName(signup, rsvp)) await rsvpStore.setSlackName(signup.slackId, PLACEHOLDER_NAME, "placeholder");
    if (created && ref) await appStore.recordReferral(signup.slackId, ref);
  } catch (err) {
    console.error("signup record failed", err);
  }
}

const KEEP_REFERRER = { "referrer-policy": "strict-origin-when-cross-origin" };
const countReferralVisit = createReferralVisits();

function captureReferral(req, res, url) {
  const code = (url.searchParams.get("ref") ?? "").toLowerCase();
  const kept = new URLSearchParams();
  for (const name of ["utm_source", "utm_medium", "utm_campaign"]) {
    const value = utmValue(url.searchParams.get(name));
    if (value) kept.set(name, value);
  }
  const headers = { location: kept.size ? `/?${kept}` : "/", "cache-control": "no-store", ...KEEP_REFERRER };
  if (REFERRAL_CODE.test(code)) countReferralVisit(req);
  const existing = readCookie(req, "ref") ?? "";
  if (REFERRAL_CODE.test(code) && !REFERRAL_CODE.test(existing)) {
    headers["set-cookie"] = cookieHeader("ref", code, 30 * 24 * 60 * 60);
  }
  return send(res, 302, "", headers);
}

function pagePath(pathname) {
  const decoded = normalizedPath(pathname);
  if (decoded === null) return pathname;
  const trimmed = decoded.replace(/\.(br|gz)$/, "").replace(/\/index\.html$/, "").replace(/\.html$/, "");
  return trimmed.length > 1 ? trimmed.replace(/\/+$/, "") : trimmed || "/";
}

function slackSummary(slack) {
  if (!slack.ok) return `could not add you to #tty: ${slack.reason}`;
  return slack.already ? "already in #tty" : "added to #tty on Slack";
}

function takePendingSlack(slackId) {
  const now = Date.now();
  for (const [id, entry] of pendingSlack) if (entry.expires < now) pendingSlack.delete(id);
  const entry = pendingSlack.get(slackId);
  pendingSlack.delete(slackId);
  return entry?.slack ? { ...entry.slack, bulletin: entry.bulletin ?? null } : null;
}

async function callback(req, res, url) {
  const params = url.searchParams;
  const next = safeNext(readCookie(req, "next") ?? "");
  const fail = (title, detail, status) => page(res, title, detail, false, status, next);
  if (params.get("error")) return fail("login cancelled", next ? "nothing changed. you can try again any time." : "you can close this window and try again.");

  const state = params.get("state") ?? "";
  const expected = readCookie(req, "oauthState") ?? "";
  const stateBytes = Buffer.from(state);
  const expectedBytes = Buffer.from(expected);
  if (!state || stateBytes.length !== expectedBytes.length || !timingSafeEqual(stateBytes, expectedBytes)) {
    return fail("login expired", next ? "try logging in again." : "run `hc auth login` again from the terminal.");
  }

  const code = params.get("code");
  if (!code) return fail("login failed", "no authorization code was returned.");

  try {
    const accessToken = await exchangeCode(code, redirectUri(origin(req)));
    const info = await userInfo(accessToken);
    if (!info.slack_id) {
      return fail("no Slack account linked", "tty is for Hack Club Slack members. Link Slack to your Hack Club Auth account, then try again.");
    }

    if (!isSlackId(info.slack_id)) return fail("no Slack account linked", "the Slack account on your Hack Club Auth profile isn't valid.");
    if (await isBannedNow(info.slack_id)) return fail("this account can't sign in", "contact the organizers if you think this is a mistake.", 403);

    const { name, source: nameSource } = await nameForLogin(info.slack_id);
    const headers = { "cache-control": "no-store" };
    setSession(headers, { sub: info.sub, slackId: info.slack_id, name });
    headers["set-cookie"] = [
      ...(Array.isArray(headers["set-cookie"]) ? headers["set-cookie"] : [headers["set-cookie"]]),
      expiredCookie("oauthState"),
      expiredCookie("next"),
      expiredCookie("source"),
    ];
    const ref = readCookie(req, "ref") ?? "";
    if (ref) headers["set-cookie"].push(expiredCookie("ref"));
    const [slack, bulletin] = await Promise.all([
      inviteToChannel(info.slack_id),
      inviteToBulletin(info.slack_id),
      recordSignup({ slackId: info.slack_id, name, nameSource, sub: info.sub, source: sourceFromCookie(req, readCookie(req, "source"), REFERRAL_CODE.test(ref)) }, ref),
      refreshIdentity(info.slack_id, accessToken, info),
    ]);
    await rewardPassiveReferralOnLogin(info.slack_id, process.env.APP_URL || origin(req));
    pendingSlack.set(info.slack_id, { slack, bulletin, expires: Date.now() + PENDING_TTL_MS });
    serverEvent("login_completed");
    if (next) return send(res, 303, "", { ...headers, location: next });
    return html(res, 200, authPage(`logged in as ${name}`, `${slackSummary(slack)}. you can close this window and go back to the terminal.`, true), { ...authPageHeaders, ...headers });
  } catch (err) {
    console.error("hca callback failed", err);
    return fail("login failed", "something went wrong talking to Hack Club Auth. try again.", 502);
  }
}

function me(req, res) {
  const user = getSession(req);
  if (!user) return json(res, 401, { user: null });
  const slack = takePendingSlack(user.slackId);
  const channel = slackConfig()?.channel;
  return json(res, 200, {
    user: { name: user.name, slackId: user.slackId, ...(user.dev && { dev: true }) },
    ...(slack && {
      slack: { ok: slack.ok, ...(slack.already !== undefined && { already: slack.already }), ...(slack.reason && { reason: slack.reason }) },
      channelUrl: channel ? `https://hackclub.slack.com/archives/${channel}` : null,
      ...(slack.bulletin && { bulletin: slack.bulletin, bulletinUrl: `https://hackclub.slack.com/archives/${bulletinChannel()}` }),
    }),
  });
}

async function logout(req, res) {
  if (!sameOrigin(req)) return json(res, 403, { error: "forbidden" });
  const token = tokenFromRequest(req);
  const session = token ? verifySession(token) : null;
  if (session?.sid && !(await revokeSession(session.sid, session.exp))) return json(res, 503, { error: "could not log out, try again in a moment" });
  const headers = {};
  clearSession(headers);
  return json(res, 200, { ok: true }, headers);
}

const avatarLimit = createRateLimiter({ limit: 60, windowMs: 60_000 });

async function avatarRoute(req, res) {
  if (req.method !== "GET") return json(res, 405, { error: "method not allowed" });
  const user = getSession(req);
  if (!user) return json(res, 401, { error: "log in first" });
  if (!avatarLimit(user.slackId)) return json(res, 429, { error: "too many requests" }, { "retry-after": "60" });
  return sendAvatar(res, await slackAvatar(user.slackId));
}

function limited(handler) {
  return (req, res, url) => {
    if (authLimit(clientIp(req))) return handler(req, res, url);
    return html(res, 429, authPage("too many attempts", "wait a minute and try again.", false), {
      ...authPageHeaders,
      "cache-control": "no-store",
      "retry-after": "60",
    });
  };
}

const routes = {
  "/api/auth/login": limited((req, res, url) => (req.method === "GET" ? login(req, res, url) : json(res, 405, { error: "method not allowed" }))),
  "/api/auth/callback": limited((req, res, url) =>
    req.method === "GET" ? callback(req, res, url) : json(res, 405, { error: "method not allowed" })),
  "/api/auth/me": (req, res) => (req.method === "GET" ? me(req, res) : json(res, 405, { error: "method not allowed" })),
  "/api/me/avatar": avatarRoute,
  "/api/auth/logout": (req, res) => (req.method === "POST" ? logout(req, res) : json(res, 405, { error: "method not allowed" })),
  "/api/t": createBeacon(),
  ...appRoutes,
  ...campaignRoutes,
  ...galleryRoutes,
  ...adminRoutes,
  ...mcpRoutes,
  ...thesisRoutes,
  ...thesisHoursRoutes,
};

if (dev) {
  const localOnly = (handler) => (req, res, url) => (isLocalRequest(req) ? handler(req, res, url) : json(res, 404, { error: "not found" }));
  routes["/__reload"] = localOnly(reloadStream);
  routes["/__reload.js"] = localOnly((req, res) => send(res, 200, RELOAD_CLIENT, { "content-type": TYPES[".js"], "cache-control": "no-store" }));
}

const server = createServer((req, res) => {
  if (req.headers["next-action"] !== undefined) {
    send(res, 400, "bad request\n", { "content-type": "text/plain" });
    return;
  }
  try {
    const url = baseUrl(req);
    if (normalizedPath(url.pathname) === null) return void send(res, 400, "bad request\n", { "content-type": "text/plain" });
    if (url.pathname === LEGACY_SUBMIT || url.pathname.startsWith(`${LEGACY_SUBMIT}/`)) {
      return void send(res, 302, "", { location: "/me/projects", "cache-control": "no-store", ...KEEP_REFERRER });
    }
    if (isThesisPath(url.pathname)) {
      return void Promise.resolve(thesisAdminHandler(req, res, url)).catch((err) => {
        console.error("thesis admin route failed:", err?.name, err?.code);
        if (!res.headersSent) json(res, 500, { error: { code: "internal", message: "Something went wrong on our side." } });
        else res.destroy();
      });
    }
    const route = routes[url.pathname];
    if (route) return void Promise.resolve(route(req, res, url)).catch((err) => {
      console.error("route failed:", err);
      if (!res.headersSent) json(res, 500, { error: "internal server error" });
      else res.destroy();
    });
    if (url.pathname.startsWith("/api/")) return json(res, 404, { error: "not found" });
    if (isAdminPage(url.pathname)) {
      return void Promise.resolve(adminPage(req, res, (gatedReq, gatedRes, pathname) => serveStatic(gatedReq, gatedRes, pathname, "admin"))).catch((err) => {
        console.error("admin page failed:", err);
        if (!res.headersSent) send(res, 500, "internal server error\n", { "content-type": "text/plain" });
        else res.destroy();
      });
    }
    if (isAdminPath(url.pathname)) return void notAdmin(res);
    if (req.method === "GET" && url.pathname === "/" && url.searchParams.has("ref")) return void captureReferral(req, res, url);
    const pagePathname = pagePath(url.pathname);
    const moved = MOVED_PAGES.get(pagePathname);
    if (moved) return void send(res, 302, "", { location: `${moved}${url.search}`, "cache-control": "no-store", ...KEEP_REFERRER });
    const accountPage = isAccountPage(pagePathname);
    if (accountPage && !getSession(req)) {
      return void send(res, 302, "", { location: gatedLogin(req, url.searchParams, pagePathname), "cache-control": "no-store" });
    }
    return void Promise.resolve(serveStatic(req, res, url.pathname, accountPage ? "me" : null)).catch((err) => {
      console.error("static failed:", err);
      if (!res.headersSent) send(res, 500, "internal server error\n", { "content-type": "text/plain" });
      else res.destroy();
    });
  } catch (err) {
    console.error("request failed:", err);
    if (!res.headersSent) send(res, 500, "internal server error\n", { "content-type": "text/plain" });
    else res.destroy();
  }
});

const chat = createChat();
server.on("upgrade", (req, socket, head) => {
  socket.on("error", () => socket.destroy());
  try {
    const { pathname } = new URL(req.url ?? "/", "http://localhost");
    if (pathname === chat.path) return chat.handleUpgrade(req, socket, head);
    socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n", () => socket.destroy());
  } catch (err) {
    console.error("upgrade failed:", err);
    socket.destroy();
  }
});

if (dev) {
  let timer;
  let running = false;
  let pending = false;
  const rebuild = async () => {
    if (running) {
      pending = true;
      return;
    }
    running = true;
    do {
      pending = false;
      try {
        await devBuild();
        console.log("client rebuilt");
        reloadPages();
      } catch (err) {
        console.error("client rebuild failed:", err.stderr || err);
      }
    } while (pending);
    running = false;
  };
  for (const dir of ["src", "public", "scripts", "tuis", "guides"]) {
    try {
      watch(new URL(`./${dir}/`, import.meta.url), { recursive: true }, () => {
        clearTimeout(timer);
        timer = setTimeout(rebuild, 80);
      });
    } catch {
      console.error(`dev watch unavailable for ${dir}`);
    }
  }
}

const MAX_FRAMES = 20;
const label = (value) => (typeof value === "string" || typeof value === "number" ? String(value).replace(/[^\w.$-]/g, "").slice(0, 60) : "");

function failureSummary(kind, err) {
  try {
    if (err === null || typeof err !== "object") return `${kind}: ${typeof err}`;
    const name = label(err.name) || "unknown";
    const code = label(err.code);
    const message = typeof err.message === "string" ? err.message : "";
    const frames = typeof err.stack === "string"
      ? err.stack.split("\n").filter((line) => /^\s+at \S/.test(line) && !message.includes(line.trim())).slice(0, MAX_FRAMES).map((line) => line.slice(0, 300))
      : [];
    return [`${kind}: ${name}${code ? ` (${code})` : ""}`, ...frames].join("\n");
  } catch {
    return `${kind}: unreadable error`;
  }
}

function keepRunning() {
  process.on("uncaughtException", (err) => console.error(failureSummary("uncaught exception", err)));
  process.on("unhandledRejection", (err) => console.error(failureSummary("unhandled rejection", err)));
}

startUnifiedWorker();
startMailingListWorker();
startThesisShipWorker();
startThesisStatusSync();
startTrafficJob();
startNameRefresh();
void refreshBans();
await Promise.race([refreshRevokedSessions(), new Promise((resolve) => setTimeout(resolve, 3000))]);
server.listen(port, host, () => {
  keepRunning();
  console.log(`> ready on http://localhost:${port} (${dev ? "dev" : "production"}, listening on ${host ?? "all interfaces"})`);
});

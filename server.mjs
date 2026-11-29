import { createServer } from "node:http";
import { createReadStream, existsSync, realpathSync, statSync, watch } from "node:fs";
import { fileURLToPath } from "node:url";
import { randomBytes, timingSafeEqual } from "node:crypto";
import path from "node:path";
import { createChat } from "./server/chat.mjs";
import { createOpenTui } from "./server/opentui.mjs";
import { buildClient } from "./scripts/client-build.mjs";
import { authPage, authPageHeaders } from "./server/auth-page.mjs";
import { baseUrl, clientIp, createRateLimiter, html, json, origin, parseCookies, sameOrigin, send, serializeCookie, withSecurityHeaders } from "./server/http.mjs";
import { HCA, SCOPES, STATE_COOKIE, exchangeCode, hcaConfig, redirectUri, slackDisplayName, userInfo } from "./server/hca.mjs";
import { clearSession, getSession, isBanned, setSession } from "./server/session.mjs";
import { inviteToChannel, isSlackId, slackConfig } from "./server/slack-invite.mjs";
import { rsvpStore } from "./server/rsvp-store.mjs";
import { sanitize } from "./src/lib/chat-shared.mjs";
import { SUBMIT_SCOPES, submitFormUrl, verifySubmitSignature } from "./server/submit-link.mjs";

const dist = fileURLToPath(new URL("./dist/", import.meta.url));
const port = Number(process.env.PORT ?? 3000);
const dev = process.env.NODE_ENV !== "production";
const secure = process.env.NODE_ENV === "production";
const MAX_NAME = 32;
const MAX_PROFILE_NAME = 120;
const MAX_EMAIL = 254;
const authLimit = createRateLimiter({ limit: 20, windowMs: 60_000 });

if (!dev && !process.env.APP_URL) throw new Error("APP_URL must be set in production");

if (dev || !existsSync(path.join(dist, "index.html"))) await buildClient();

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
};

function page(res, title, detail, ok, status = ok ? 200 : 400) {
  return html(res, status, authPage(title, detail, ok), { ...authPageHeaders, "cache-control": "no-store" });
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

async function serveStatic(req, res, pathname) {
  let rel;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    return send(res, 400, "bad request\n", { "content-type": "text/plain" });
  }
  if (rel === "" || rel.endsWith("/")) rel += "index.html";
  else if (!path.extname(rel)) rel += existsSync(path.join(dist, rel)) ? "/index.html" : ".html";
  if (rel.includes("\0")) return send(res, 400, "bad request\n", { "content-type": "text/plain" });

  const lexical = path.resolve(distReal, "." + rel);
  if (!lexical.startsWith(distReal)) return send(res, 403, "forbidden\n", { "content-type": "text/plain" });

  const filePath = contained(lexical);
  if (!filePath) return send(res, 404, "not found\n", { "content-type": "text/plain" });
  const stat = statSync(filePath);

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
          : /\.(html|js)$/.test(filePath) || pathname === "/ico.png"
            ? "no-cache"
            : "public, max-age=31536000, immutable",
    etag,
  };
  if (encoding) {
    headers["content-encoding"] = encoding;
    headers.vary = "Accept-Encoding";
  }
  if (req.headers["if-none-match"] === etag) {
    res.writeHead(304, withSecurityHeaders({ etag, "cache-control": headers["cache-control"], vary: headers.vary }));
    return res.end();
  }
  res.writeHead(200, withSecurityHeaders(headers));
  if (req.method === "HEAD") return res.end();
  createReadStream(file).pipe(res);
}

function login(req, res, url, purpose = "login") {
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

  const state = `${purpose}.${randomBytes(16).toString("base64url")}`;
  const target = new URL(`${HCA}/oauth/authorize`);
  target.searchParams.set("client_id", clientId);
  target.searchParams.set("redirect_uri", redirectUri(origin(req)));
  target.searchParams.set("response_type", "code");
  target.searchParams.set("scope", purpose === "submit" ? SUBMIT_SCOPES : SCOPES);
  target.searchParams.set("state", state);

  send(res, 307, "", {
    location: target.toString(),
    "cache-control": "no-store",
    "set-cookie": serializeCookie(STATE_COOKIE, state, {
      httpOnly: true,
      sameSite: "Lax",
      secure,
      path: "/api/auth",
      maxAge: 600,
    }),
  });
}

const PENDING_TTL_MS = 2 * 60_000;
const pendingSlack = new Map();

async function recordSignup(signup) {
  try {
    await rsvpStore.add(signup);
  } catch (err) {
    console.error("signup record failed", err);
  }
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
  return entry?.slack ?? null;
}

function profileField(value, max) {
  return sanitize(typeof value === "string" ? value : "").slice(0, max);
}

function splitDisplayName(display) {
  const at = display.indexOf(" ");
  return at < 0 ? [display, ""] : [display.slice(0, at), display.slice(at + 1).trim()];
}

async function callback(req, res, url) {
  const params = url.searchParams;
  if (params.get("error")) return page(res, "login cancelled", "you can close this window and try again.", false);

  const state = params.get("state") ?? "";
  const expected = parseCookies(req.headers.cookie).get(STATE_COOKIE) ?? "";
  const stateBytes = Buffer.from(state);
  const expectedBytes = Buffer.from(expected);
  if (!state || stateBytes.length !== expectedBytes.length || !timingSafeEqual(stateBytes, expectedBytes)) {
    return page(res, "login expired", "run `hc auth login` again from the terminal.", false);
  }

  const code = params.get("code");
  if (!code) return page(res, "login failed", "no authorization code was returned.", false);

  try {
    const info = await userInfo(await exchangeCode(code, redirectUri(origin(req))));
    if (!info.slack_id) {
      return page(
        res,
        "no Slack account linked",
        "chat is for Hack Club Slack members. Link Slack to your Hack Club Auth account, then try again.",
        false,
      );
    }

    if (!isSlackId(info.slack_id)) return page(res, "no Slack account linked", "the Slack account on your Hack Club Auth profile isn't valid.", false);
    if (isBanned(info.slack_id)) return page(res, "this account can't sign in", "contact the organizers if you think this is a mistake.", false, 403);

    const raw = (await slackDisplayName(info.slack_id)) ?? info.nickname ?? info.name ?? info.slack_id;
    const name = sanitize(raw).slice(0, MAX_NAME) || info.slack_id;
    const [firstFallback, lastFallback] = splitDisplayName(name);
    const firstName = profileField(info.given_name, MAX_PROFILE_NAME) || firstFallback;
    const lastName = profileField(info.family_name, MAX_PROFILE_NAME) || lastFallback;
    const email = profileField(info.email, MAX_EMAIL);
    if (state.startsWith("submit.")) {
      const clearState = serializeCookie(STATE_COOKIE, "", { path: "/api/auth", maxAge: 0 });
      return send(res, 303, "", {
        location: submitFormUrl(info, { firstName, lastName, email }),
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
        "set-cookie": clearState,
      });
    }
    const headers = { "cache-control": "no-store" };
    setSession(headers, { sub: info.sub, slackId: info.slack_id, name, firstName, lastName, email });
    const clear = serializeCookie(STATE_COOKIE, "", { path: "/api/auth", maxAge: 0 });
    headers["set-cookie"] = [...(Array.isArray(headers["set-cookie"]) ? headers["set-cookie"] : [headers["set-cookie"]]), clear];
    const [slack] = await Promise.all([inviteToChannel(info.slack_id), recordSignup({ slackId: info.slack_id, name, sub: info.sub })]);
    pendingSlack.set(info.slack_id, { slack, expires: Date.now() + PENDING_TTL_MS });
    return html(res, 200, authPage(`logged in as ${name}`, `${slackSummary(slack)}. you can close this window and go back to the terminal.`, true), { ...authPageHeaders, ...headers });
  } catch (err) {
    console.error("hca callback failed", err);
    return page(res, "login failed", "something went wrong talking to Hack Club Auth. try again.", false, 502);
  }
}

function me(req, res) {
  const user = getSession(req);
  if (!user) return json(res, 401, { user: null });
  const slack = takePendingSlack(user.slackId);
  const channel = slackConfig()?.channel;
  return json(res, 200, {
    user: {
      name: user.name,
      slackId: user.slackId,
      firstName: user.firstName ?? "",
      lastName: user.lastName ?? "",
      email: user.email ?? "",
    },
    ...(slack && { slack, channelUrl: channel ? `https://hackclub.slack.com/archives/${channel}` : null }),
  });
}

function logout(req, res) {
  if (!sameOrigin(req)) return json(res, 403, { error: "forbidden" });
  const headers = {};
  clearSession(headers);
  return json(res, 200, { ok: true }, headers);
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
  "/api/submit": limited((req, res, url) => (req.method === "GET" ? login(req, res, url, "submit") : json(res, 405, { error: "method not allowed" }))),
  "/api/submit/verify": limited((req, res, url) => {
    return json(res, 200, { ok: verifySubmitSignature(url.searchParams) }, { "cache-control": "no-store" });
  }),
  "/api/auth/me": (req, res) => (req.method === "GET" ? me(req, res) : json(res, 405, { error: "method not allowed" })),
  "/api/auth/logout": (req, res) => (req.method === "POST" ? logout(req, res) : json(res, 405, { error: "method not allowed" })),
};

const server = createServer((req, res) => {
  if (req.headers["next-action"] !== undefined) {
    send(res, 400, "bad request\n", { "content-type": "text/plain" });
    return;
  }
  try {
    const url = baseUrl(req);
    const route = routes[url.pathname];
    if (route) return void Promise.resolve(route(req, res, url)).catch((err) => {
      console.error("route failed:", err);
      if (!res.headersSent) json(res, 500, { error: "internal server error" });
      else res.destroy();
    });
    if (url.pathname.startsWith("/api/")) return json(res, 404, { error: "not found" });
    return void Promise.resolve(serveStatic(req, res, url.pathname)).catch((err) => {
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
const openTui = createOpenTui();
server.on("upgrade", (req, socket, head) => {
  socket.on("error", () => socket.destroy());
  try {
    const { pathname } = new URL(req.url ?? "/", "http://localhost");
    if (pathname === chat.path) return chat.handleUpgrade(req, socket, head);
    if (pathname === openTui.path) return openTui.handleUpgrade(req, socket, head);
    socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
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
        await buildClient();
        console.log("client rebuilt");
      } catch (err) {
        console.error("client rebuild failed:", err);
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

server.listen(port, () => console.log(`> ready on http://localhost:${port} (${dev ? "dev" : "production"})`));

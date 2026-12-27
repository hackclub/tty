import path from "node:path";

const COOKIE_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const trimSpaces = (text) => text.replace(/^[ \t]+|[ \t]+$/g, "");

export function parseCookies(header = "") {
  const jar = new Map();
  const repeated = new Set();
  for (const part of String(header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i <= 0) continue;
    const name = trimSpaces(part.slice(0, i));
    if (!COOKIE_NAME.test(name)) continue;
    const value = trimSpaces(part.slice(i + 1));
    if (repeated.has(name)) continue;
    if (jar.has(name)) {
      jar.delete(name);
      repeated.add(name);
      continue;
    }
    try {
      jar.set(name, decodeURIComponent(value));
    } catch {
      jar.set(name, value);
    }
  }
  return jar;
}

export function serializeCookie(name, value, { path = "/", maxAge, httpOnly, sameSite, secure } = {}) {
  let out = `${name}=${encodeURIComponent(value)}; Path=${path}`;
  if (typeof maxAge === "number") out += `; Max-Age=${maxAge}`;
  if (httpOnly) out += "; HttpOnly";
  if (sameSite) out += `; SameSite=${sameSite}`;
  if (secure) out += "; Secure";
  return out;
}

const SECURITY_COOKIES = {
  session: "tty_session",
  oauthState: "tty_oauth_state",
  next: "tty_next",
  ref: "tty_ref",
  source: "tty_source",
  hackatimeState: "tty_hackatime_state",
  mcpRequest: "tty_mcp_request",
};

const secureCookies = () => process.env.NODE_ENV === "production";

export function cookieName(key) {
  const name = Object.hasOwn(SECURITY_COOKIES, key) ? SECURITY_COOKIES[key] : null;
  if (!name) throw new Error(`unknown cookie ${key}`);
  return secureCookies() ? `__Host-${name}` : name;
}

export function readCookie(req, key) {
  return parseCookies(req.headers.cookie).get(cookieName(key));
}

export function cookieHeader(key, value, maxAge) {
  return serializeCookie(cookieName(key), value, { path: "/", maxAge, httpOnly: true, sameSite: "Lax", secure: secureCookies() });
}

export const expiredCookie = (key) => cookieHeader(key, "", 0);

const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://cdn.hackclub.com https://user-cdn.hackclub-assets.com",
  "font-src 'self'",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

export function withSecurityHeaders(headers = {}) {
  const out = {
    "x-content-type-options": "nosniff",
    "referrer-policy": "same-origin",
    "x-frame-options": "DENY",
    "cross-origin-opener-policy": "same-origin",
    ...headers,
  };
  if (process.env.NODE_ENV === "production") out["strict-transport-security"] ??= "max-age=31536000; includeSubDomains";
  if (String(out["content-type"] ?? "").startsWith("text/html")) out["content-security-policy"] ??= CSP;
  return out;
}

export function clientIp(req) {
  const forwarded = req.headers["x-forwarded-for"];
  const nearest = typeof forwarded === "string" ? forwarded.split(",").at(-1).trim() : "";
  return nearest || req.socket.remoteAddress || "unknown";
}

export function rateKey(address) {
  const value = String(address ?? "unknown").replace(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i, "$1");
  if (!value.includes(":")) return value;
  const zone = value.split("%")[0];
  const [head, tail = ""] = zone.split("::");
  const groups = head ? head.split(":") : [];
  const tailGroups = tail ? tail.split(":") : [];
  if (zone.includes("::")) while (groups.length + tailGroups.length < 8) groups.push("0");
  const full = [...groups, ...tailGroups].slice(0, 8).map((g) => g.padStart(4, "0").toLowerCase());
  return full.length === 8 ? `${full.slice(0, 4).join(":")}::/64` : value;
}

export function createRateLimiter({ limit, windowMs, maxEntries = 10_000 }) {
  const hits = new Map();
  return (key) => {
    const now = Date.now();
    if (hits.size >= maxEntries) {
      for (const [k, v] of hits) if (v.reset <= now) hits.delete(k);
      if (hits.size >= maxEntries) hits.delete(hits.keys().next().value);
    }
    const entry = hits.get(key);
    if (!entry || entry.reset <= now) {
      hits.set(key, { count: 1, reset: now + windowMs });
      return true;
    }
    entry.count += 1;
    return entry.count <= limit;
  };
}

export function send(res, status, body, headers = {}) {
  const out = { status, headers: withSecurityHeaders(headers) };
  if (out.headers["set-cookie"] && !Array.isArray(out.headers["set-cookie"])) {
    out.headers["set-cookie"] = [out.headers["set-cookie"]];
  }
  res.writeHead(status, out.headers);
  res.end(body);
}

export function json(res, status, data, headers = {}) {
  send(res, status, JSON.stringify(data), {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...headers,
  });
}

export function html(res, status, body, headers = {}) {
  send(res, status, body, { "content-type": "text/html; charset=utf-8", ...headers });
}

export function sameOrigin(req) {
  const header = req.headers.origin;
  if (!header) return false;
  try {
    const { host } = new URL(header);
    const allowed = [req.headers.host, process.env.APP_URL && new URL(process.env.APP_URL).host];
    return allowed.includes(host);
  } catch {
    return false;
  }
}

export function origin(req) {
  const proto = req.headers["x-forwarded-proto"] ?? (req.socket.encrypted ? "https" : "http");
  return `${proto}://${req.headers.host}`;
}

export function baseUrl(req) {
  return new URL(req.url ?? "/", origin(req));
}

export function normalizedPath(pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  return path.posix.normalize(decoded.replace(/\\/g, "/").replace(/\0/g, ""));
}

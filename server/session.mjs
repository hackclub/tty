import { parseCookies, serializeCookie } from "./http.mjs";
import { isSlackId } from "./slack-invite.mjs";
import { SESSION_COOKIE, SESSION_MAX_AGE_S, signSession, verifySession } from "../src/lib/session-token.mjs";
import { sanitize } from "../src/lib/chat-shared.mjs";
import { chatIdKey, hmacHex } from "./keys.mjs";
import { assertNotBanned, isBannedInDb } from "./bans.mjs";
import { overrideName } from "./slack-profile.mjs";
import { isSessionRevoked, revocationsReady } from "./revoked-sessions.mjs";

export const STAFF_SESSION_MAX_AGE_S = 7 * 24 * 60 * 60;
export const REVOCATION_UNAVAILABLE_MESSAGE = "try again in a moment";
export const STALE_SESSION_MESSAGE = "your session is too old for this, log out and log in again";

const options = {
  httpOnly: true,
  sameSite: "Lax",
  secure: process.env.NODE_ENV === "production",
  path: "/",
};

const bannedByEnv = (slackId) =>
  (process.env.BANNED_SLACK_IDS ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean)
    .includes(slackId);

export function isBanned(slackId) {
  return bannedByEnv(slackId) || isBannedInDb(slackId);
}

export async function isBannedNow(slackId) {
  return bannedByEnv(slackId) || (await assertNotBanned(slackId));
}

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/i;

export const isLoopbackAddress = (address) => LOOPBACK.has(String(address ?? ""));

export const devMode = () => (process.env.NODE_ENV ?? "") === "" || process.env.NODE_ENV === "development";

export function isLocalRequest(req) {
  const socket = req.socket;
  if (!socket || !isLoopbackAddress(socket.remoteAddress) || !isLoopbackAddress(socket.localAddress)) return false;
  if (!isLoopbackAddress(socket.server?.address?.()?.address)) return false;
  if (!LOCAL_HOST.test(String(req.headers.host ?? ""))) return false;
  if (req.headers["x-forwarded-for"] !== undefined || req.headers.forwarded !== undefined || req.headers["x-real-ip"] !== undefined) return false;
  const origin = req.headers.origin;
  if (origin !== undefined) {
    try {
      if (!LOCAL_HOST.test(new URL(origin).host)) return false;
    } catch {
      return false;
    }
  }
  return true;
}

function devUserFromEnv() {
  const raw = (process.env.DEV_USER ?? "").trim();
  if (!raw) return null;
  if (!devMode()) {
    console.warn(`DEV_USER is set but ignored because NODE_ENV is ${process.env.NODE_ENV}`);
    return null;
  }
  const split = raw.indexOf(":");
  const prefix = split > 0 ? raw.slice(0, split) : "";
  const [slackId, rawName] = isSlackId(prefix) ? [prefix, raw.slice(split + 1)] : ["UDEVUSER", raw];
  const name = sanitize(rawName).slice(0, 32) || slackId;
  console.log(`DEV_USER is active for loopback requests to localhost only: they act as ${name} (${slackId}). never set it in production`);
  return { sub: `dev:${slackId}`, slackId, name };
}

const devUser = devUserFromEnv();

export function chatId(slackId) {
  return hmacHex(chatIdKey(), `chat:${slackId}`).slice(0, 16);
}

export function sessionFromToken(token) {
  const user = token ? verifySession(token) : null;
  if (!user || isBanned(user.slackId) || isSessionRevoked(user.sid)) return null;
  const name = overrideName(user.slackId);
  return name && name !== user.name ? { ...user, name } : user;
}

export function tokenFromRequest(req) {
  return parseCookies(req.headers.cookie).get(SESSION_COOKIE);
}

export function sessionIsFresh(user, nowMs = Date.now()) {
  if (!user) return false;
  if (user.dev) return true;
  return typeof user.issuedAt === "number" && nowMs / 1000 - user.issuedAt <= STAFF_SESSION_MAX_AGE_S && user.issuedAt <= nowMs / 1000 + 60;
}

export function staffSessionProblem(user) {
  if (!sessionIsFresh(user)) return { status: 401, message: STALE_SESSION_MESSAGE };
  if (!user.dev && !revocationsReady()) return { status: 503, message: REVOCATION_UNAVAILABLE_MESSAGE };
  return null;
}

function devSession(req) {
  if (!devUser || isBanned(devUser.slackId) || !devMode() || !isLocalRequest(req)) return null;
  const now = Math.floor(Date.now() / 1000);
  return { ...devUser, exp: now + SESSION_MAX_AGE_S, issuedAt: now, dev: true };
}

export function getSession(req) {
  return sessionFromToken(tokenFromRequest(req)) ?? devSession(req);
}

export function setSession(headers, user) {
  const cookie = serializeCookie(SESSION_COOKIE, signSession(user), { ...options, maxAge: SESSION_MAX_AGE_S });
  const existing = headers["set-cookie"];
  headers["set-cookie"] = existing ? [...(Array.isArray(existing) ? existing : [existing]), cookie] : cookie;
}

export function clearSession(headers) {
  const cookie = serializeCookie(SESSION_COOKIE, "", { ...options, maxAge: 0 });
  const existing = headers["set-cookie"];
  headers["set-cookie"] = existing ? [...(Array.isArray(existing) ? existing : [existing]), cookie] : cookie;
}

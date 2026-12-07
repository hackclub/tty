import { createHmac } from "node:crypto";
import { parseCookies, serializeCookie } from "./http.mjs";
import { isSlackId } from "./slack-invite.mjs";
import { SESSION_COOKIE, SESSION_MAX_AGE_S, sessionSecret, signSession, verifySession } from "../src/lib/session-token.mjs";
import { sanitize } from "../src/lib/chat-shared.mjs";

const options = {
  httpOnly: true,
  sameSite: "Lax",
  secure: process.env.NODE_ENV === "production",
  path: "/",
};

export function isBanned(slackId) {
  return (process.env.BANNED_SLACK_IDS ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean)
    .includes(slackId);
}

function devUserFromEnv() {
  const raw = (process.env.DEV_USER ?? "").trim();
  if (!raw) return null;
  if (process.env.NODE_ENV === "production") {
    console.warn("DEV_USER is set but ignored because NODE_ENV is production");
    return null;
  }
  const split = raw.indexOf(":");
  const prefix = split > 0 ? raw.slice(0, split) : "";
  const [slackId, rawName] = isSlackId(prefix) ? [prefix, raw.slice(split + 1)] : ["UDEVUSER", raw];
  const name = sanitize(rawName).slice(0, 32) || slackId;
  console.log(`DEV_USER is active: requests without a session act as ${name} (${slackId}). never set it in production`);
  return { sub: `dev:${slackId}`, slackId, name };
}

const devUser = devUserFromEnv();

export function chatId(slackId) {
  return createHmac("sha256", sessionSecret()).update(`chat:${slackId}`).digest("hex").slice(0, 16);
}

export function sessionFromToken(token) {
  const user = token ? verifySession(token) : null;
  return user && !isBanned(user.slackId) ? user : null;
}

function devSession() {
  if (!devUser || isBanned(devUser.slackId)) return null;
  return { ...devUser, exp: Math.floor(Date.now() / 1000) + SESSION_MAX_AGE_S, dev: true };
}

export function getSession(req) {
  return sessionFromToken(parseCookies(req.headers.cookie).get(SESSION_COOKIE)) ?? devSession();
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

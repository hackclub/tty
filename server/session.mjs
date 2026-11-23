import { createHmac } from "node:crypto";
import { parseCookies, serializeCookie } from "./http.mjs";
import { SESSION_COOKIE, SESSION_MAX_AGE_S, sessionSecret, signSession, verifySession } from "../src/lib/session-token.mjs";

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

export function chatId(slackId) {
  return createHmac("sha256", sessionSecret()).update(`chat:${slackId}`).digest("hex").slice(0, 16);
}

export function sessionFromToken(token) {
  const user = token ? verifySession(token) : null;
  return user && !isBanned(user.slackId) ? user : null;
}

export function getSession(req) {
  return sessionFromToken(parseCookies(req.headers.cookie).get(SESSION_COOKIE));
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

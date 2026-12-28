import { sanitize } from "../src/lib/chat-shared.mjs";
import { hackatimeStore } from "./hackatime-store.mjs";
import { identityFor } from "./identity-store.mjs";

const DEFAULT_URL = "https://hackatime.hackclub.com";
const SCOPES = "profile read";
const TIMEOUT_MS = 8000;
const CACHE_MS = 60_000;
const ERROR_CACHE_MS = 10_000;
const MAX_CACHE_ENTRIES = 5000;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const MAX_PROJECTS = 250;
const MAX_LOOKUP_NAMES = 50;
const MAX_NAME_LENGTH = 80;

export class HackatimeError extends Error {
  constructor(status, reason, message, upstream = 0) {
    super(message);
    this.status = status;
    this.reason = reason;
    this.upstream = upstream;
  }
}

const rejectedByHackatime = (err) => err.upstream >= 400 && err.upstream < 500;

const cache = new Map();

const hackatimeUrl = () => (process.env.HACKATIME_URL || DEFAULT_URL).replace(/\/+$/, "");
const clientId = () => process.env.HACKATIME_CLIENT_ID ?? "";
const clientSecret = () => process.env.HACKATIME_CLIENT_SECRET ?? "";

export const hackatimeConfigured = () => Boolean(clientId() && clientSecret());

export function hackatimeStartDate() {
  const date = (process.env.EVENT_START_DATE || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const parsed = new Date(`${date}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date ? date : null;
}

const START_DATE_MISSING = "EVENT_START_DATE is unset or not a valid YYYY-MM-DD date";
let warnedStartDate = false;

export function checkHackatimeStartDate() {
  const since = hackatimeStartDate();
  if (since || !hackatimeConfigured()) return since;
  if (process.env.NODE_ENV === "production") throw new Error(`${START_DATE_MISSING}; set it before starting with Hackatime configured`);
  if (!warnedStartDate) console.warn(`${START_DATE_MISSING}, so Hackatime hours count from the start of time (development only)`);
  warnedStartDate = true;
  return null;
}

function eventStart() {
  try {
    return checkHackatimeStartDate();
  } catch {
    throw new HackatimeError(503, "not_configured", "EVENT_START_DATE isn't set on this server, so Hackatime hours can't be counted");
  }
}

const unavailable = (message) => new HackatimeError(502, "unavailable", message);
const notConfigured = () => new HackatimeError(503, "not_configured", "Hackatime isn't set up on this server");
const notConnected = () => new HackatimeError(409, "not_connected", "connect your Hackatime account first");

async function call(path, { token, form, params } = {}) {
  const url = new URL(`${hackatimeUrl()}${path}`);
  for (const [name, value] of Object.entries(params ?? {})) if (value) url.searchParams.set(name, value);
  let res;
  try {
    res = await fetch(url, {
      method: form ? "POST" : "GET",
      headers: {
        accept: "application/json",
        "user-agent": "tty",
        ...(token && { authorization: `Bearer ${token}` }),
        ...(form && { "content-type": "application/x-www-form-urlencoded" }),
      },
      body: form ? new URLSearchParams(form) : undefined,
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    if (err?.name === "TimeoutError") throw new HackatimeError(504, "unavailable", "Hackatime took too long to answer");
    throw unavailable("couldn't reach Hackatime");
  }
  if (res.status === 401) throw new HackatimeError(401, "unauthorized", "Hackatime didn't accept the token");
  if (!res.ok) throw new HackatimeError(502, "unavailable", `Hackatime answered with status ${res.status}`, res.status);
  const declared = Number(res.headers.get("content-length"));
  if (declared > MAX_RESPONSE_BYTES) throw unavailable("Hackatime sent too much data");
  const raw = await res.arrayBuffer();
  if (raw.byteLength > MAX_RESPONSE_BYTES) throw unavailable("Hackatime sent too much data");
  let body;
  try {
    body = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    throw unavailable("Hackatime sent an unexpected response");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) throw unavailable("Hackatime sent an unexpected response");
  return body;
}

function cleanProjects(body) {
  if (!Array.isArray(body.projects)) throw unavailable("Hackatime sent an unexpected response");
  const byName = new Map();
  for (const item of body.projects) {
    if (!item || typeof item !== "object" || item.archived === true || typeof item.name !== "string") continue;
    const name = sanitize(item.name);
    const seconds = Number(item.total_seconds);
    if (!name || name.length > MAX_NAME_LENGTH || byName.has(name) || !Number.isFinite(seconds) || seconds < 0) continue;
    byName.set(name, { name, seconds: Math.round(seconds) });
  }
  return [...byName.values()].sort((a, b) => b.seconds - a.seconds || a.name.localeCompare(b.name));
}

function tokenFields(body, previous) {
  if (typeof body.access_token !== "string" || !body.access_token) throw unavailable("Hackatime sent an unexpected token response");
  const lifetime = Number(body.expires_in);
  return {
    accessToken: body.access_token,
    refreshToken: typeof body.refresh_token === "string" && body.refresh_token ? body.refresh_token : (previous?.refreshToken ?? null),
    expiresAt: Number.isFinite(lifetime) && lifetime > 0 ? new Date(Date.now() + lifetime * 1000) : null,
    scope: typeof body.scope === "string" ? body.scope.slice(0, 200) : "",
  };
}

export function hackatimeAuthorizeUrl({ state, redirectUri }) {
  if (!hackatimeConfigured()) throw notConfigured();
  const url = new URL(`${hackatimeUrl()}/oauth/authorize`);
  url.searchParams.set("client_id", clientId());
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", SCOPES);
  url.searchParams.set("state", state);
  return url.toString();
}

async function revoke(token) {
  await call("/oauth/revoke", { form: { token, client_id: clientId(), client_secret: clientSecret() } }).catch(() => {});
}

function forget(slackId) {
  for (const key of cache.keys()) if (key.startsWith(`${slackId}|`)) cache.delete(key);
}

const sameEmail = (value) => (typeof value === "string" ? value.trim().toLowerCase() : "");

async function ownerProblem(me, slackId) {
  if (typeof me.slack_id === "string" && me.slack_id) return me.slack_id === slackId ? null : "mismatch";
  if (!Number.isSafeInteger(me.id)) return "no_slack";
  const email = sameEmail((await identityFor(slackId))?.email);
  return email && Array.isArray(me.emails) && me.emails.some((entry) => sameEmail(entry) === email) ? null : "no_slack";
}

const OWNER_MESSAGES = {
  mismatch: "that Hackatime account belongs to a different Slack account",
  no_slack: "that Hackatime account isn't linked to Slack",
  taken: "that Hackatime account is connected to another maker",
};

export async function connectHackatime(slackId, { code, redirectUri }) {
  if (!hackatimeConfigured()) throw notConfigured();
  const exchanged = await call("/oauth/token", {
    form: { grant_type: "authorization_code", code, redirect_uri: redirectUri, client_id: clientId(), client_secret: clientSecret() },
  }).catch((err) => {
    throw rejectedByHackatime(err) ? new HackatimeError(400, "exchange_failed", "Hackatime didn't accept the login code") : err;
  });
  const token = tokenFields(exchanged);
  const me = await call("/api/v1/authenticated/me", { token: token.accessToken });
  const hackatimeUserId = Number.isSafeInteger(me.id) ? me.id : null;
  const connect = async () => (await ownerProblem(me, slackId)) ?? ((await hackatimeStore.claim(slackId, { ...token, hackatimeUserId })) ? null : "taken");
  const problem = await connect().catch(async (err) => {
    await revoke(token.accessToken);
    throw err;
  });
  if (problem) {
    await revoke(token.accessToken);
    throw new HackatimeError(403, problem, OWNER_MESSAGES[problem]);
  }
  forget(slackId);
}

async function refresh(slackId, stored) {
  if (!stored.refreshToken) return null;
  try {
    const body = await call("/oauth/token", {
      form: { grant_type: "refresh_token", refresh_token: stored.refreshToken, client_id: clientId(), client_secret: clientSecret() },
    });
    const token = tokenFields(body, stored);
    await hackatimeStore.save(slackId, { ...token, hackatimeUserId: stored.hackatimeUserId });
    return token.accessToken;
  } catch (err) {
    if (err.reason === "unauthorized" || rejectedByHackatime(err)) return null;
    throw err;
  }
}

async function accessToken(slackId) {
  const stored = await hackatimeStore.get(slackId);
  if (!stored) return null;
  if (stored.expiresAt && stored.expiresAt.getTime() <= Date.now() + 60_000) return refresh(slackId, stored);
  return stored.accessToken;
}

async function withToken(slackId, load) {
  const token = await accessToken(slackId);
  if (!token) return null;
  try {
    return await load(token);
  } catch (err) {
    if (err.reason !== "unauthorized") throw err;
    await hackatimeStore.remove(slackId);
    forget(slackId);
    return null;
  }
}

const fetchProjects = (token, since, names, until) =>
  call("/api/v1/authenticated/projects", { token, params: { start_date: since, end_date: until, projects: names?.join(",") } }).then(cleanProjects);

function prune(now) {
  for (const [key, entry] of cache) if (entry.expires <= now) cache.delete(key);
  while (cache.size >= MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value);
}

function cached(key, load) {
  const now = Date.now();
  const hit = cache.get(key);
  if (hit && hit.expires > now) return hit.result;
  if (cache.size >= MAX_CACHE_ENTRIES) prune(now);
  const result = load();
  const entry = { expires: now + CACHE_MS, result };
  cache.set(key, entry);
  result.then(
    (value) => {
      if (value === null) cache.delete(key);
    },
    () => {
      entry.expires = Math.min(entry.expires, Date.now() + ERROR_CACHE_MS);
    },
  );
  return result;
}

export async function hackatimeConnected(slackId) {
  return hackatimeStore.connected(slackId);
}

export async function hackatimeProjects(slackId) {
  if (!hackatimeConfigured()) throw notConfigured();
  const since = eventStart();
  const projects = await cached(`${slackId}|list|${since}`, () => withToken(slackId, (token) => fetchProjects(token, since)));
  if (!projects) throw notConnected();
  return { projects: projects.filter((project) => !since || project.seconds > 0).slice(0, MAX_PROJECTS), since };
}

export async function assertOwnHackatimeProjects(slackId, names, { shipping = false } = {}) {
  const wanted = [...new Set(names ?? [])];
  if (!wanted.length || !hackatimeConfigured()) return;
  if (!shipping && !(await hackatimeConnected(slackId))) return;
  const since = eventStart();
  const owned = await cached(`${slackId}|list|${since}`, () => withToken(slackId, (token) => fetchProjects(token, since)));
  if (!owned) throw notConnected();
  const known = new Set(owned.map((project) => project.name));
  const unknown = wanted.filter((name) => !known.has(name));
  if (unknown.length) {
    throw new HackatimeError(400, "unknown_project", `these aren't Hackatime projects on your account: ${unknown.join(", ")}. pick them from your own list`);
  }
}

const lookupNames = (names) => [...new Set((Array.isArray(names) ? names : []).filter((name) => typeof name === "string" && name && !name.includes(",")))].slice(0, MAX_LOOKUP_NAMES);

export async function hackatimeHours(slackId, names, { fresh = false } = {}) {
  if (!hackatimeConfigured()) throw notConfigured();
  const since = eventStart();
  const wanted = lookupNames(names);
  const load = () => withToken(slackId, async (token) => (wanted.length ? fetchProjects(token, since, wanted) : []));
  const found = fresh ? await load() : await cached(`${slackId}|hours|${since}|${wanted.join(",")}`, load);
  if (!found) return { connected: false, projects: [], totalSeconds: 0, since };
  const seconds = new Map(found.map((project) => [project.name, project.seconds]));
  const projects = wanted.map((name) => ({ name, seconds: seconds.get(name) ?? 0, tracked: seconds.has(name) }));
  return { connected: true, projects, totalSeconds: projects.reduce((sum, project) => sum + project.seconds, 0), since };
}

export async function hackatimeWindowSeconds(slackId, names, { from, to }) {
  if (!hackatimeConfigured()) throw notConfigured();
  const wanted = lookupNames(names);
  if (!wanted.length) return 0;
  const eventDate = eventStart();
  const start = eventDate && new Date(`${eventDate}T00:00:00Z`) > from ? new Date(`${eventDate}T00:00:00Z`) : from;
  if (!(to > start)) return 0;
  const since = start.toISOString();
  const until = to.toISOString();
  const found = await cached(`${slackId}|window|${since}|${until}|${wanted.join(",")}`, () =>
    withToken(slackId, (token) => fetchProjects(token, since, wanted, until)),
  );
  if (!found) throw notConnected();
  return found.reduce((sum, project) => sum + project.seconds, 0);
}

export async function hackatimeProjectRanges(slackId, names) {
  if (!hackatimeConfigured()) throw notConfigured();
  const since = eventStart();
  const wanted = [...new Set((Array.isArray(names) ? names : []).filter((name) => typeof name === "string" && name && !name.includes(",")))].slice(0, MAX_LOOKUP_NAMES);
  const body = await withToken(slackId, (token) => call("/api/v1/users/my/projects/details", { token, params: { start_date: since, projects: wanted.join(",") } }));
  if (!body) throw notConnected();
  const stored = await hackatimeStore.get(slackId);
  const listed = Array.isArray(body.projects) ? body.projects : [];
  const ranges = wanted.map((name) => {
    const entry = listed.find((item) => item && typeof item === "object" && item.name === name);
    return { name, first: typeof entry?.first_heartbeat === "string" ? entry.first_heartbeat : null, last: typeof entry?.last_heartbeat === "string" ? entry.last_heartbeat : null };
  });
  return { hackatimeUserId: stored?.hackatimeUserId ?? null, ranges, since };
}

export async function hackatimeWindowProjects(slackId, { start, end }) {
  if (!(await hackatimeStore.get(slackId))) return { state: "not_linked", projects: [] };
  const since = `${start}T00:00:00.000Z`;
  const until = new Date(new Date(`${end}T00:00:00Z`).getTime() + 86_400_000).toISOString();
  let found;
  try {
    found = await withToken(slackId, (token) => fetchProjects(token, since, undefined, until));
  } catch (err) {
    if (err.upstream === 403) return { state: "token_expired", projects: [] };
    throw err;
  }
  return found ? { state: "ok", projects: found } : { state: "token_expired", projects: [] };
}

import { sanitize } from "../src/lib/chat-shared.mjs";
import { send } from "./http.mjs";
import { rsvpStore } from "./rsvp-store.mjs";
import { safeGet } from "./safe-fetch.mjs";
import { isSlackId } from "./slack-invite.mjs";

export const PLACEHOLDER_NAME = "Hack Clubber";
export const MAX_NAME = 32;

const NAME_TTL_MS = 24 * 60 * 60 * 1000;
const AVATAR_TTL_MS = 3 * 60 * 60 * 1000;
const MAX_NAMES = 5000;
const MAX_AVATARS = 300;
const MAX_AVATAR_BYTES = 1024 * 1024;
const MAX_REDIRECTS = 3;
const REFRESH_EVERY_MS = 2500;

const names = new Map();
const avatars = new Map();
const overrides = new Map();

export const profileSource = {
  get: safeGet,
};

const cachetBase = () => (process.env.CACHET_URL || "https://cachet.dunkirk.sh").replace(/\/+$/, "");

const remember = (map, key, value, limit) => {
  map.delete(key);
  map.set(key, value);
  while (map.size > limit) map.delete(map.keys().next().value);
};

export function cleanName(raw) {
  return sanitize(String(raw ?? "")).trim().slice(0, MAX_NAME);
}

export async function fetchSlackProfile(slackId) {
  if (!isSlackId(slackId)) return null;
  try {
    const res = await fetch(`${cachetBase()}/users/${encodeURIComponent(slackId)}`, { signal: AbortSignal.timeout(5_000) });
    if (!res.ok) return null;
    const data = await res.json();
    const display = cleanName(data.displayName);
    const real = cleanName(data.realName);
    const unknown = display === "Unknown" && !real;
    const name = unknown ? "" : display || real;
    return { name: name || null, imageUrl: typeof data.imageUrl === "string" ? data.imageUrl : null };
  } catch {
    return null;
  }
}

export async function slackName(slackId, { fresh = false } = {}) {
  const hit = names.get(slackId);
  if (!fresh && hit && Date.now() - hit.at < NAME_TTL_MS) return hit.name;
  const profile = await fetchSlackProfile(slackId);
  if (profile?.name) {
    remember(names, slackId, { at: Date.now(), name: profile.name }, MAX_NAMES);
    overrides.set(slackId, profile.name);
  }
  return profile?.name ?? null;
}

export function overrideName(slackId) {
  return overrides.get(slackId) ?? null;
}

export function forgetNames() {
  names.clear();
  avatars.clear();
  overrides.clear();
}

export async function nameForLogin(slackId) {
  const fetched = await slackName(slackId, { fresh: true });
  if (fetched) return { name: fetched, source: "slack" };
  const stored = await rsvpStore.get(slackId).catch(() => null);
  if (stored?.name) return { name: stored.name, source: null };
  return { name: PLACEHOLDER_NAME, source: "placeholder" };
}

export async function refreshNextName() {
  const slackId = await rsvpStore.claimStaleName();
  if (!slackId) return false;
  const name = await slackName(slackId, { fresh: true });
  if (name) await rsvpStore.setSlackName(slackId, name);
  return true;
}

export function startNameRefresh() {
  let busy = false;
  const timer = setInterval(async () => {
    if (busy || !process.env.DATABASE_URL) return;
    busy = true;
    try {
      await refreshNextName();
    } catch (err) {
      console.error("slack name refresh failed", err?.message ?? err);
    } finally {
      busy = false;
    }
  }, REFRESH_EVERY_MS);
  timer.unref();
  return timer;
}

const ALLOWED_HOSTS = [/(^|\.)slack-edge\.com$/, /(^|\.)gravatar\.com$/, /(^|\.)dunkirk\.sh$/];

export const isAvatarHost = (hostname) => ALLOWED_HOSTS.some((pattern) => pattern.test(String(hostname).toLowerCase()));

export function sniffAvatar(body) {
  if (body.length >= 8 && body.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (body.length >= 3 && body[0] === 0xff && body[1] === 0xd8 && body[2] === 0xff) return "image/jpeg";
  if (body.length >= 12 && body.toString("latin1", 0, 4) === "RIFF" && body.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  if (body.length >= 6 && ["GIF87a", "GIF89a"].includes(body.toString("latin1", 0, 6))) return "image/gif";
  return null;
}

async function downloadAvatar(start) {
  let target = start;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    let url;
    try {
      url = new URL(target);
    } catch {
      return null;
    }
    if (url.protocol !== "https:" || !isAvatarHost(url.hostname)) return null;
    const res = await profileSource.get(url.href, { maxBytes: MAX_AVATAR_BYTES + 1, timeoutMs: 6_000, headers: { accept: "image/*" } });
    if (res.status >= 300 && res.status < 400 && res.headers.location) {
      target = new URL(res.headers.location, url).href;
      continue;
    }
    if (res.status !== 200 || res.truncated || res.body.length === 0 || res.body.length > MAX_AVATAR_BYTES) return null;
    const type = sniffAvatar(res.body);
    return type ? { type, body: res.body } : null;
  }
  return null;
}

export async function slackAvatar(slackId) {
  if (!isSlackId(slackId)) return null;
  const hit = avatars.get(slackId);
  if (hit && Date.now() - hit.at < AVATAR_TTL_MS) return hit.image;
  let image = null;
  try {
    const profile = await fetchSlackProfile(slackId);
    if (profile?.imageUrl) image = await downloadAvatar(profile.imageUrl);
  } catch {
    image = null;
  }
  if (image) remember(avatars, slackId, { at: Date.now(), image }, MAX_AVATARS);
  return image;
}

export function sendAvatar(res, image) {
  if (!image) return send(res, 404, "", { "cache-control": "no-store" });
  return send(res, 200, image.body, { "content-type": image.type, "cache-control": "private, max-age=3600", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; sandbox" });
}

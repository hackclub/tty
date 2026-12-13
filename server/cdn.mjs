import { publicUrl } from "./safe-fetch.mjs";
const DEFAULT_BASE = "https://cdn.hackclub.com";
const TIMEOUT_MS = 20_000;
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const MAX_URL_LENGTH = 2000;
const CDN_ORIGIN = "https://cdn.hackclub.com";

export const CDN_IMAGE_HOSTS = ["cdn.hackclub.com", "user-cdn.hackclub-assets.com"];
export const MAX_IMAGE_BYTES = MAX_UPLOAD_BYTES;

export class CdnError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
    this.expose = true;
  }
}

export const cdnConfigured = () => Boolean(process.env.HACKCLUB_CDN_API_KEY);

function base() {
  const override = process.env.NODE_ENV === "production" ? "" : process.env.HACKCLUB_CDN_URL;
  return (override || DEFAULT_BASE).replace(/\/+$/, "");
}

export function isCdnImageUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.port && CDN_IMAGE_HOSTS.includes(url.hostname);
  } catch {
    return false;
  }
}

function requireKey() {
  const key = process.env.HACKCLUB_CDN_API_KEY;
  if (!key) throw new CdnError(503, "image uploads aren't set up, HACKCLUB_CDN_API_KEY is missing");
  return key;
}

async function send(path, init) {
  const key = requireKey();
  let res;
  try {
    res = await fetch(`${base()}${path}`, {
      ...init,
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { ...init.headers, authorization: `Bearer ${key}`, accept: "application/json" },
    });
  } catch {
    throw new CdnError(502, "the Hack Club CDN is unavailable, try again in a moment");
  }
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (res.status === 402) throw new CdnError(402, "the Hack Club CDN storage quota is full");
  if (res.status === 401 || res.status === 403) throw new CdnError(502, "the Hack Club CDN refused the API key");
  if (!res.ok) {
    const detail = typeof body?.message === "string" ? `: ${body.message.slice(0, 160)}` : "";
    throw new CdnError(res.status >= 500 ? 502 : 400, `the Hack Club CDN rejected the image${detail}`);
  }
  if (!body || typeof body.url !== "string" || !body.url.startsWith(`${CDN_ORIGIN}/`) || !isCdnImageUrl(body.url)) {
    throw new CdnError(502, "the Hack Club CDN returned an unexpected URL");
  }
  return { url: body.url, id: typeof body.id === "string" ? body.id : null, size: Number.isInteger(body.size) ? body.size : null };
}

export async function uploadToCdn({ bytes, filename, contentType }) {
  if (!bytes?.length) throw new CdnError(400, "the image is empty");
  if (bytes.length > MAX_UPLOAD_BYTES) throw new CdnError(413, "the image is over 5 MB");
  const form = new FormData();
  form.append("file", new Blob([bytes], { type: contentType }), filename);
  return send("/api/v4/upload", { method: "POST", body: form });
}

export async function importToCdn(source) {
  const url = publicUrl(String(source));
  if (!url) throw new CdnError(400, "the image URL must be a public https URL");
  if (String(source).length > MAX_URL_LENGTH) throw new CdnError(400, "the image URL must be an https URL");
  return send("/api/v4/upload_from_url", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url: url.href }) });
}

export function sniffImage(bytes) {
  const b = bytes;
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return "image/png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 6 && b.subarray(0, 4).toString("latin1") === "GIF8" && (b[4] === 0x37 || b[4] === 0x39) && b[5] === 0x61) return "image/gif";
  if (b.length >= 12 && b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  return null;
}

const EXTENSIONS = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };

export function safeFilename(raw, type) {
  let name = "";
  try {
    name = decodeURIComponent(String(raw ?? ""));
  } catch {
    name = String(raw ?? "");
  }
  const stem = name
    .replace(/\.[^.]*$/, "")
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 60);
  return `${stem || "prize"}.${EXTENSIONS[type]}`;
}

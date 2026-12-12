import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const WINDOW_SECONDS = 300;
export const NONCE_SECONDS = 600;
const KEY_ID = /^[A-Za-z0-9_-]{1,32}$/;
const NONCE = /^[A-Za-z0-9_-]{16,64}$/;
const SIGNATURE = /^v1=[0-9a-f]{64}$/;
const SLACK_ID = /^[A-Za-z0-9]{0,32}$/;
const ROLES = new Set(["superadmin", "admin", "reviewer", "system"]);
export const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{8,128}$/;

function encode(value) {
  let out = "";
  for (const byte of Buffer.from(value, "utf8")) {
    const char = String.fromCharCode(byte);
    out += /[A-Za-z0-9\-._~]/.test(char) ? char : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return out;
}

function decode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function canonicalQuery(rawQuery) {
  const pairs = String(rawQuery ?? "")
    .replace(/^\?/, "")
    .split("&")
    .filter((part) => part !== "")
    .map((part) => {
      const index = part.indexOf("=");
      const name = index === -1 ? part : part.slice(0, index);
      const value = index === -1 ? "" : part.slice(index + 1);
      return [encode(decode(name)), encode(decode(value))];
    });
  const compare = (left, right) => (left < right ? -1 : left > right ? 1 : 0);
  pairs.sort((left, right) => compare(left[0], right[0]) || compare(left[1], right[1]));
  return pairs.map(([name, value]) => `${name}=${value}`).join("&");
}

export const bodyHash = (body) => createHash("sha256").update(body ?? "").digest("hex");

export function signingMessage(request) {
  return [
    "v1",
    String(request.timestamp),
    request.nonce,
    request.method.toUpperCase(),
    request.path,
    canonicalQuery(request.query),
    request.keyId,
    request.actor,
    request.actorSlackId ?? "",
    request.role,
    request.pii ? "1" : "0",
    request.idempotencyKey ?? "",
    bodyHash(request.body ?? ""),
  ].join("\n");
}

export const signRequest = (secret, request) => `v1=${createHmac("sha256", secret).update(signingMessage(request), "utf8").digest("hex")}`;

export function signatureMatches(secret, request, signature) {
  const expected = Buffer.from(signRequest(secret, request));
  const given = Buffer.from(String(signature ?? ""));
  return expected.length === given.length && timingSafeEqual(expected, given);
}

export function parseSecrets(raw = process.env.THESIS_ADMIN_SECRETS) {
  const secrets = new Map();
  for (const part of String(raw ?? "").split(",")) {
    const entry = part.trim();
    const colon = entry.indexOf(":");
    if (colon < 1) continue;
    const keyId = entry.slice(0, colon).trim();
    const secret = entry.slice(colon + 1).trim();
    if (KEY_ID.test(keyId) && secret) secrets.set(keyId, secret);
  }
  return secrets;
}

const one = (headers, name) => {
  const value = headers[name];
  return typeof value === "string" ? value : undefined;
};

export function readSigningHeaders(headers) {
  const keyId = one(headers, "x-thesis-key-id");
  const timestamp = one(headers, "x-thesis-timestamp");
  const nonce = one(headers, "x-thesis-nonce");
  const actor = one(headers, "x-thesis-actor");
  const actorSlackId = one(headers, "x-thesis-actor-slack-id") ?? "";
  const role = one(headers, "x-thesis-role");
  const pii = one(headers, "x-thesis-pii");
  const signature = one(headers, "x-thesis-signature");
  const idempotencyKey = one(headers, "idempotency-key") ?? "";
  const valid =
    keyId !== undefined && KEY_ID.test(keyId) &&
    timestamp !== undefined && /^[0-9]{1,12}$/.test(timestamp) &&
    nonce !== undefined && NONCE.test(nonce) &&
    actor !== undefined && actor.length > 0 && actor.length <= 320 && !/[\s\n\r]/.test(actor) &&
    SLACK_ID.test(actorSlackId) &&
    role !== undefined && ROLES.has(role) &&
    (pii === "0" || pii === "1") &&
    signature !== undefined && SIGNATURE.test(signature);
  if (!valid) return null;
  return { keyId, timestamp: Number(timestamp), nonce, actor, actorSlackId, role, pii: pii === "1", signature, idempotencyKey };
}

export const timestampFresh = (timestamp, nowSeconds = Math.floor(Date.now() / 1000)) => Math.abs(nowSeconds - timestamp) <= WINDOW_SECONDS;

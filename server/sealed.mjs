import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { identityKeys } from "./keys.mjs";

const aad = (orderId, slackId) => Buffer.from(`order:${orderId}:${slackId}`);

// for personal data the Thesis admin api keeps to replay an answer, bound to that request
export function sealText(text, context) {
  const { keys, current } = identityKeys();
  if (!current) throw new Error("no encryption key is configured, so this answer can't be kept");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keys.get(current), iv);
  cipher.setAAD(Buffer.from(context));
  const body = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  return [current, iv.toString("base64"), cipher.getAuthTag().toString("base64"), body.toString("base64")].join(":");
}

export function openText(sealed, context) {
  const [kid, iv, tag, body] = String(sealed ?? "").split(":");
  const key = identityKeys().keys.get(kid);
  if (!key || !iv || !tag || !body) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64"));
    decipher.setAAD(Buffer.from(context));
    decipher.setAuthTag(Buffer.from(tag, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(body, "base64")), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

export function sealFulfilment(orderId, slackId, note) {
  if (!note) return null;
  const { keys, current } = identityKeys();
  if (!current) throw new Error("no encryption key is configured, so fulfilment notes can't be stored");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keys.get(current), iv);
  cipher.setAAD(aad(orderId, slackId));
  const body = Buffer.concat([cipher.update(note, "utf8"), cipher.final()]);
  return [current, iv.toString("base64"), cipher.getAuthTag().toString("base64"), body.toString("base64")].join(":");
}

export function openFulfilment(row) {
  if (!row?.fulfilment_sealed) return "";
  const [kid, iv, tag, body] = String(row.fulfilment_sealed).split(":");
  const key = identityKeys().keys.get(kid);
  if (!key || !iv || !tag || !body) return "";
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64"));
    decipher.setAAD(aad(row.id, row.slack_id));
    decipher.setAuthTag(Buffer.from(tag, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(body, "base64")), decipher.final()]).toString("utf8");
  } catch {
    return "";
  }
}

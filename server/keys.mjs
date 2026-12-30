import { createHash, createHmac, hkdfSync, timingSafeEqual } from "node:crypto";
import { sessionSecret } from "../src/lib/session-token.mjs";

export const KEY_LABELS = {
  session: "tty session",
  chatId: "tty chat id",
  hackatimeToken: "tty hackatime token",
  identity: "tty identity",
  campaign: "tty campaign opt out",
};

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

const derive = (label) => Buffer.from(hkdfSync("sha256", sessionSecret(), "", label, 32));

function dedicatedKey(name) {
  const raw = (process.env[name] ?? "").trim();
  if (!raw) return null;
  const key = BASE64.test(raw) ? Buffer.from(raw, "base64") : null;
  if (!key || key.length !== 32) throw new Error(`${name} must be 32 bytes, base64 encoded`);
  return key;
}

export const sessionSigningSecret = () => sessionSecret();

export const chatIdKey = () => derive(KEY_LABELS.chatId);

export const campaignKey = () => derive(KEY_LABELS.campaign);

const inProduction = () => process.env.NODE_ENV === "production";

export function hackatimeTokenKeys() {
  const dedicated = dedicatedKey("HACKATIME_TOKEN_KEY");
  if (inProduction()) {
    if (!dedicated) throw new Error("HACKATIME_TOKEN_KEY must be set in production");
    return { current: dedicated, derived: null, legacy: null };
  }
  return {
    current: dedicated ?? derive(KEY_LABELS.hackatimeToken),
    derived: derive(KEY_LABELS.hackatimeToken),
    legacy: Buffer.from(hkdfSync("sha256", sessionSecret(), "", "tty hackatime tokens", 32)),
  };
}

export function identityKeys() {
  const keys = new Map();
  const dedicated = dedicatedKey("IDENTITY_ENCRYPTION_KEY");
  if (dedicated) keys.set("k1", dedicated);
  if (process.env.SESSION_SECRET && !inProduction()) {
    keys.set("s2", derive(KEY_LABELS.identity));
    keys.set("s1", Buffer.from(hkdfSync("sha256", process.env.SESSION_SECRET, "", "tty identity v1", 32)));
  }
  return { keys, current: dedicated ? "k1" : keys.has("s2") ? "s2" : null };
}

export function safeEqual(a, b) {
  const digest = (value) => createHash("sha256").update(String(value ?? "")).digest();
  return timingSafeEqual(digest(a), digest(b));
}

export const hmacHex = (key, data) => createHmac("sha256", key).update(data).digest("hex");

export function securityConfigProblems(env = process.env) {
  const problems = [];
  if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 32) problems.push("SESSION_SECRET must be set to at least 32 characters");
  if (env.NODE_ENV === "production" && !(env.IDENTITY_ENCRYPTION_KEY ?? "").trim()) problems.push("IDENTITY_ENCRYPTION_KEY must be set in production (32 random bytes, base64)");
  if (env.NODE_ENV === "production" && env.HACKATIME_CLIENT_ID && env.HACKATIME_CLIENT_SECRET && !(env.HACKATIME_TOKEN_KEY ?? "").trim()) {
    problems.push("HACKATIME_TOKEN_KEY must be set in production when Hackatime is configured (32 random bytes, base64)");
  }
  for (const name of ["IDENTITY_ENCRYPTION_KEY", "HACKATIME_TOKEN_KEY"]) {
    const raw = (env[name] ?? "").trim();
    if (raw && !(BASE64.test(raw) && Buffer.from(raw, "base64").length === 32)) problems.push(`${name} must be 32 bytes, base64 encoded`);
  }
  if ((env.REVIEW_PROVIDER ?? "").trim().toLowerCase() === "thesis") {
    const secrets = ["THESIS_INGEST_URL", "THESIS_INGEST_SECRET", "THESIS_WEBHOOK_SECRET"].map((name) => [name, (env[name] ?? "").trim()]);
    if (env.NODE_ENV === "production") for (const [name, value] of secrets) if (!value) problems.push(`${name} must be set in production when REVIEW_PROVIDER is thesis`);
    const ingest = secrets[1][1];
    const webhook = secrets[2][1];
    if (ingest && webhook && ingest === webhook) problems.push("THESIS_INGEST_SECRET and THESIS_WEBHOOK_SECRET must be different");
  }
  return problems;
}

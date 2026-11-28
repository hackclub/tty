import { createHmac, timingSafeEqual } from "node:crypto";

export const SUBMIT_FORM = "https://forms.hackclub.com/t/ug54Vy274aus";
export const SUBMIT_SCOPES = "openid profile email slack_id address birthdate verification_status";

const SIGNED = ["slack_id", "first_name", "last_name", "email", "birthdate", "address_line_1", "address_line_2", "city", "state", "zip", "country", "verification", "ts"];

function submitKey() {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 32) throw new Error("SESSION_SECRET must be set");
  return createHmac("sha256", secret).update("tty submit link").digest();
}

function signature(params) {
  const payload = JSON.stringify(SIGNED.map((key) => params[key] ?? ""));
  return createHmac("sha256", submitKey()).update(payload).digest("hex");
}

function text(value, max = 200) {
  return typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max) : "";
}

export function submitFormUrl(info, { firstName, lastName, email }) {
  const address = info.address && typeof info.address === "object" ? info.address : {};
  const street = typeof address.street_address === "string" ? address.street_address : "";
  const [line1 = "", ...rest] = street.split(/[\r\n]+/).map((line) => text(line)).filter(Boolean);
  const ts = String(Math.floor(Date.now() / 1000));
  const params = {
    slack_id: info.slack_id,
    first_name: firstName,
    last_name: lastName,
    email,
    birthdate: text(info.birthdate, 10),
    address_line_1: line1,
    address_line_2: rest.join(", "),
    city: text(address.locality),
    state: text(address.region),
    zip: text(address.postal_code, 20),
    country: text(address.country),
    verification: text(info.verification_status, 40),
    ts,
  };
  params.sig = signature(params);
  const url = new URL(SUBMIT_FORM);
  for (const [key, value] of Object.entries(params)) if (value) url.searchParams.set(key, value);
  return url.toString();
}

export function verifySubmitSignature(searchParams) {
  const params = Object.fromEntries(SIGNED.map((key) => [key, searchParams.get(key) ?? ""]));
  const sig = searchParams.get("sig") ?? "";
  if (!params.slack_id || !/^\d{1,12}$/.test(params.ts) || !/^[0-9a-f]{64}$/.test(sig)) return false;
  return timingSafeEqual(Buffer.from(signature(params)), Buffer.from(sig));
}

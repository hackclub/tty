import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { hcaIdentity } from "./hca.mjs";
import { regionForCountry } from "../src/lib/regions.mjs";
import { identityKeys } from "./keys.mjs";
import { rsvpStore } from "./rsvp-store.mjs";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS identities (
  slack_id text PRIMARY KEY,
  sealed text NOT NULL,
  complete boolean NOT NULL DEFAULT false,
  missing text[] NOT NULL DEFAULT '{}',
  verification_status text NOT NULL DEFAULT '',
  ysws_eligible boolean,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE identities ADD COLUMN IF NOT EXISTS region text;
ALTER TABLE identities ADD COLUMN IF NOT EXISTS region_changed_at timestamptz;
`;

export const IDENTITY_KEYS = [
  "firstName",
  "lastName",
  "legalFirstName",
  "legalLastName",
  "email",
  "phone",
  "birthday",
  "addressLine1",
  "addressLine2",
  "city",
  "state",
  "postalCode",
  "country",
];

const ADDRESS_KEYS = ["addressLine1", "addressLine2", "city", "state", "postalCode", "country"];

const REQUIRED = {
  firstName: "first name",
  lastName: "last name",
  email: "email",
  birthday: "birthday",
  addressLine1: "street address",
  city: "city",
  state: "state or province",
  postalCode: "postal code",
  country: "country",
};

export const IDENTITY_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
export const REGION_LOCK_MS = 30 * 24 * 60 * 60 * 1000;
export const identityStale = (checkedAt, now = Date.now()) => !checkedAt || now - new Date(checkedAt).getTime() > IDENTITY_MAX_AGE_MS;

const text = (value) => (typeof value === "string" ? value.trim().slice(0, 300) : "");

export function addressesFromHca(addresses) {
  if (!Array.isArray(addresses)) return [];

  return addresses
    .filter((address) => address && typeof address === "object")
    .map((address) => ({
      id: text(address.id),
      firstName: text(address.first_name),
      lastName: text(address.last_name),
      addressLine1: text(address.line_1),
      addressLine2: text(address.line_2),
      city: text(address.city),
      state: text(address.state),
      postalCode: text(address.postal_code),
      country: text(address.country),
      phone: text(address.phone_number),
      primary: address.primary === true,
    }))
    .filter((address) => address.id);
}

export function identityFromHca(identity = {}, claims = {}) {
  const addresses = Array.isArray(identity.addresses) ? identity.addresses.filter((a) => a && typeof a === "object") : [];
  const address = addresses.find((a) => a.primary === true) ?? addresses[0] ?? {};
  const oidcAddress = claims.address && typeof claims.address === "object" ? claims.address : {};
  const birthday = text(identity.birthday) || text(claims.birthdate);
  return {
    addresses: addressesFromHca(identity.addresses),
    firstName: text(identity.first_name) || text(claims.given_name),
    lastName: text(identity.last_name) || text(claims.family_name),
    legalFirstName: text(identity.legal_first_name),
    legalLastName: text(identity.legal_last_name),
    email: text(identity.primary_email) || (claims.email_verified === false ? "" : text(claims.email)),
    phone: text(identity.phone_number) || text(address.phone_number) || text(claims.phone_number),
    birthday: /^\d{4}-\d{2}-\d{2}/.test(birthday) ? birthday.slice(0, 10) : "",
    addressLine1: text(address.line_1) || text(oidcAddress.street_address),
    addressLine2: text(address.line_2) || text(oidcAddress.extended_address),
    city: text(address.city) || text(oidcAddress.locality),
    state: text(address.state) || text(oidcAddress.region),
    postalCode: text(address.postal_code) || text(oidcAddress.postal_code),
    country: text(address.country) || text(oidcAddress.country),
    verificationStatus: text(identity.verification_status) || text(claims.verification_status),
    yswsEligible: typeof identity.ysws_eligible === "boolean" ? identity.ysws_eligible : typeof claims.ysws_eligible === "boolean" ? claims.ysws_eligible : null,
  };
}

const missingOf = (identity) => Object.entries(REQUIRED).filter(([key]) => !identity[key]).map(([, label]) => label);

function seal(slackId, identity) {
  const { keys, current } = identityKeys();
  if (!current) return null;
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keys.get(current), iv);
  cipher.setAAD(Buffer.from(slackId));
  const body = Buffer.concat([cipher.update(JSON.stringify(identity), "utf8"), cipher.final()]);
  return [current, iv.toString("base64"), cipher.getAuthTag().toString("base64"), body.toString("base64")].join(":");
}

function unseal(slackId, sealed) {
  const [kid, iv, tag, body] = String(sealed).split(":");
  const key = identityKeys().keys.get(kid);
  if (!key || !iv || !tag || !body) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64"));
    decipher.setAAD(Buffer.from(slackId));
    decipher.setAuthTag(Buffer.from(tag, "base64"));
    return JSON.parse(Buffer.concat([decipher.update(Buffer.from(body, "base64")), decipher.final()]).toString("utf8"));
  } catch {
    return null;
  }
}

class IdentityStore {
  ready = null;

  async db() {
    const pool = await rsvpStore.db();
    this.ready ??= pool
      .query(SCHEMA)
      .then(() => {})
      .catch((err) => {
        this.ready = null;
        throw err;
      });
    await this.ready;
    return pool;
  }

  async row(slackId) {
    const { rows } = await (await this.db()).query("SELECT * FROM identities WHERE slack_id = $1", [slackId]);
    return rows[0] ?? null;
  }

  async open(slackId, row) {
    const identity = unseal(slackId, row.sealed);
    if (identity && row.sealed.split(":")[0] !== identityKeys().current) {
      const sealed = seal(slackId, identity);
      if (sealed) {
        await (await this.db()).query("UPDATE identities SET sealed = $2 WHERE slack_id = $1", [slackId, sealed]).catch((err) => {
          console.warn(`identity: couldn't re-encrypt a stored identity (${err?.code ?? err?.name ?? "error"})`);
        });
      }
    }
    return identity;
  }

  async save(slackId, fresh) {
    const row = await this.row(slackId);
    const previous = (row && (await this.open(slackId, row))) ?? {};
    const merged = { ...previous };
    if (Array.isArray(fresh.addresses)) merged.addresses = fresh.addresses;

    for (const key of IDENTITY_KEYS) if (fresh[key]) merged[key] = fresh[key];
    if (fresh.addressLine1) for (const key of ADDRESS_KEYS) merged[key] = fresh[key];
    merged.verificationStatus = fresh.verificationStatus || "";
    merged.yswsEligible = fresh.yswsEligible ?? null;
    const sealed = seal(slackId, merged);
    if (!sealed) return { stored: false, reason: "neither IDENTITY_ENCRYPTION_KEY nor SESSION_SECRET is set" };
    const missing = missingOf(merged);
    const previousRegion = row ? (row.region ?? regionForCountry(previous.country)) : null;
    const region = regionForCountry(merged.country) ?? previousRegion;
    const regionChanged = previousRegion !== null && previousRegion !== region;
    await (await this.db()).query(
      `INSERT INTO identities (slack_id, sealed, complete, missing, verification_status, ysws_eligible, region, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, now())
       ON CONFLICT (slack_id) DO UPDATE SET sealed = EXCLUDED.sealed, complete = EXCLUDED.complete, missing = EXCLUDED.missing,
         verification_status = EXCLUDED.verification_status, ysws_eligible = EXCLUDED.ysws_eligible, region = EXCLUDED.region,
         region_changed_at = CASE WHEN $8 THEN now() ELSE identities.region_changed_at END, updated_at = now()`,
      [slackId, sealed, missing.length === 0, missing, merged.verificationStatus, merged.yswsEligible, region, regionChanged],
    );
    return { stored: true, complete: missing.length === 0 };
  }
}

const g = globalThis;
export const identityStore = (g.__ttyIdentityStore ??= new IdentityStore());

export async function refreshIdentity(slackId, accessToken, claims = {}) {
  try {
    let hca = {};
    try {
      hca = await hcaIdentity(accessToken);
    } catch (err) {
      console.warn(`identity: ${err?.message ?? "request failed"}, using the userinfo claims only`);
    }
    const result = await identityStore.save(slackId, identityFromHca(hca, claims));
    if (!result.stored) console.warn(`identity: not stored, ${result.reason}`);
    return result;
  } catch (err) {
    console.error(`identity: refresh failed (${err?.code ?? err?.name ?? "error"})`);
    return { stored: false, reason: "refresh failed" };
  }
}

export async function identityFor(slackId) {
  const row = await identityStore.row(slackId);
  if (!row) return null;
  const identity = await identityStore.open(slackId, row);
  return identity ? { ...identity, updatedAt: row.updated_at.toISOString(), regionChangedAt: row.region_changed_at ? row.region_changed_at.toISOString() : null } : null;
}

export async function identityStatus(slackId) {
  const row = await identityStore.row(slackId);
  const readable = row ? (await identityStore.open(slackId, row)) !== null : false;
  return {
    stored: readable,
    complete: readable && row.complete,
    missing: readable ? row.missing : Object.values(REQUIRED),
    verificationStatus: readable ? row.verification_status : "",
    yswsEligible: readable ? row.ysws_eligible : null,
    checkedAt: readable ? row.updated_at.toISOString() : null,
  };
}

const RELOGIN = "log out and log in again with Hack Club Auth";

export async function identityProblem(slackId, { requireVerified = false } = {}) {
  const status = await identityStatus(slackId);
  if (!status.stored) return `tty doesn't have your shipping details from Hack Club Auth yet. ${RELOGIN} to share them`;
  if (identityStale(status.checkedAt)) return `tty last checked your Hack Club details more than 30 days ago. ${RELOGIN} to refresh them`;
  if (status.yswsEligible === false || status.verificationStatus === "ineligible") return "your Hack Club account isn't eligible for YSWS programs";
  if (!status.complete) return `your Hack Club account is missing your ${status.missing.join(", ")}. add them at auth.hackclub.com, then ${RELOGIN}`;
  if (requireVerified && status.verificationStatus !== "verified") {
    return status.verificationStatus === "pending"
      ? `your Hack Club identity verification is still pending. once it's approved, ${RELOGIN}`
      : `verify your identity at auth.hackclub.com first, then ${RELOGIN}`;
  }
  return null;
}

export async function regionChangeProblem(slackId, now = Date.now()) {
  const row = await identityStore.row(slackId);
  if (!row?.region_changed_at) return null;
  const opens = row.region_changed_at.getTime() + REGION_LOCK_MS;
  if (opens <= now) return null;
  const date = new Date(opens).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
  return `your address region changed recently, orders open again on ${date}`;
}

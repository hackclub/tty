import { IDENTITY_KEYS, identityFor, identityStatus } from "./identity-store.mjs";
import { createHash } from "node:crypto";
import { isRegion, regionForCountry } from "../src/lib/regions.mjs";
import { sealText, openText } from "./sealed.mjs";
import { rsvpStore } from "./rsvp-store.mjs";

const SHIPPING_KEYS = IDENTITY_KEYS.filter((key) => key !== "birthday");

function ageInYears(birthday) {
  const born = new Date(`${birthday}T00:00:00Z`);
  if (typeof birthday !== "string" || Number.isNaN(born.getTime())) return null;
  const now = new Date();
  let years = now.getUTCFullYear() - born.getUTCFullYear();
  if (now.getUTCMonth() < born.getUTCMonth() || (now.getUTCMonth() === born.getUTCMonth() && now.getUTCDate() < born.getUTCDate())) years--;
  return years;
}

export async function shippingDetails(slackId, orderId = null) {
  const [identity, status] = await Promise.all([
    identityFor(slackId),
    identityStatus(slackId),
  ]);

  if (!identity) return { identity: null, complete: false, missing: status.missing };

  const fields = Object.fromEntries(
    SHIPPING_KEYS.map((key) => [key, typeof identity[key] === "string" ? identity[key] : ""]),
  );

  if (orderId !== null) {
    const db = await rsvpStore.db();

    const { rows } = await db.query(
      "SELECT id, slack_id, shipping_address_sealed FROM orders WHERE id = $1 AND slack_id = $2",
      [orderId, slackId],
    );

    if (!rows[0]) throw new Error("could not find the order");

    const address = openShippingAddress(rows[0]);

    if (address) {
      Object.assign(fields, {
        firstName: address.firstName,
        lastName: address.lastName,
        addressLine1: address.addressLine1,
        addressLine2: address.addressLine2,
        city: address.city,
        state: address.state,
        postalCode: address.postalCode,
        country: address.country,
        phone: address.phone,
      });
    }
  }

  return {
    identity: {
      ...fields,
      verificationStatus: status.verificationStatus,
      ageYears: ageInYears(identity.birthday),
      updatedAt: identity.updatedAt ?? null,
    },
    complete: status.complete,
    missing: status.missing,
  };
}

export function eligibleAddresses(identity, region) {
  if (!isRegion(region) || !Array.isArray(identity?.addresses)) return [];

  return identity.addresses.filter((address) =>
    address?.id &&
    address.firstName &&
    address.lastName &&
    address.addressLine1 &&
    address.city &&
    address.state &&
    address.postalCode &&
    address.country &&
    regionForCountry(address.country) === region
  );
}

export function addressVersion(address) {
  return createHash("sha256").update(JSON.stringify(address)).digest("hex");
}

export function checkoutAddress(address) {
  return {
    id: address.id,
    version: addressVersion(address),
    firstName: address.firstName,
    lastName: address.lastName,
    addressLine1: address.addressLine1,
    addressLine2: address.addressLine2,
    city: address.city,
    state: address.state,
    postalCode: address.postalCode,
    country: address.country,
    primary: address.primary,
  };
}

const addressContext = (orderId, slackId) => `shipping:${orderId}:${slackId}`;

export function sealShippingAddress(orderId, slackId, address) {
  return sealText(JSON.stringify(address), addressContext(orderId, slackId));
}

export function openShippingAddress(order) {
  if (order.shipping_address_sealed == null) return null;

  const value = openText(order.shipping_address_sealed, addressContext(order.id, order.slack_id));
  if (!value) throw new Error("could not read the order shipping address");

  return JSON.parse(value);
}
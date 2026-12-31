import assert from "node:assert/strict";
import { test } from "node:test";
import { randomBytes } from "node:crypto";
import { addressesFromHca } from "../server/identity-store.mjs";
import {
  eligibleAddresses,
  checkoutAddress,
  addressVersion,
  sealShippingAddress,
  openShippingAddress,
} from "../server/shipping-details.mjs";

process.env.IDENTITY_ENCRYPTION_KEY = randomBytes(32).toString("base64");

const addresses = addressesFromHca([
  {
    id: "addr!one",
    first_name: "Test",
    last_name: "Maker",
    line_1: "100 Example Street",
    city: "Boston",
    state: "MA",
    postal_code: "02108",
    country: "US",
    phone_number: "+12025550101",
    primary: true,
  },
  {
    id: "addr!two",
    first_name: "Test",
    last_name: "Maker",
    line_1: "200 Example Street",
    city: "Jaipur",
    state: "Rajasthan",
    postal_code: "302001",
    country: "IN",
    primary: false,
  },
]);

test("keeps saved Hack Club Auth addresses", () => {
  assert.equal(addresses.length, 2);
  assert.equal(addresses[0].id, "addr!one");
  assert.equal(addresses[0].primary, true);
});

test("handles missing addresses", () => {
  assert.deepEqual(addressesFromHca(undefined), []);
  assert.deepEqual(eligibleAddresses(null, "us"), []);
});

test("rejects addresses outside the shop region", () => {
  const result = eligibleAddresses({ addresses }, "us");

  assert.equal(result.length, 1);
  assert.equal(result[0].id, "addr!one");
});

test("rejects incomplete addresses", () => {
  const address = { ...addresses[0], postalCode: "" };

  assert.deepEqual(
    eligibleAddresses({ addresses: [address] }, "us"),
    [],
  );
});

test("checkout omits the phone number", () => {
  const address = checkoutAddress(addresses[0]);

  assert.equal(address.id, "addr!one");
  assert.equal("phone" in address, false);
});

test("changing an address changes its version", () => {
  const changed = { ...addresses[0], addressLine1: "300 Example Street" };

  assert.notEqual(addressVersion(addresses[0]), addressVersion(changed));
});

test("stores and restores an encrypted order address", () => {
  const address = addresses[0];

  const row = {
    id: "1",
    slack_id: "UFAKE12345",
    shipping_address_sealed: sealShippingAddress("1", "UFAKE12345", address),
  };

  assert.equal(row.shipping_address_sealed.includes(address.addressLine1), false);
  assert.deepEqual(openShippingAddress(row), address);
});

test("cannot decrypt an address against another order", () => {
  const row = {
    id: "2",
    slack_id: "UFAKE12345",
    shipping_address_sealed: sealShippingAddress("1", "UFAKE12345", addresses[0]),
  };

  assert.throws(() => openShippingAddress(row));
});

test("cannot decrypt an address against another user", () => {
  const row = {
    id: "1",
    slack_id: "UFAKEOTHER",
    shipping_address_sealed: sealShippingAddress("1", "UFAKE12345", addresses[0]),
  };

  assert.throws(() => openShippingAddress(row));
});

test("old orders have no address snapshot", () => {
  assert.equal(openShippingAddress({ shipping_address_sealed: null }), null);
});
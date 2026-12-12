import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { canonicalQuery, parseSecrets, readSigningHeaders, signRequest, signatureMatches, signingMessage, timestampFresh } from "../server/thesis/signing.mjs";
import { sign as referenceSign, signingMessage as referenceMessage } from "./fixtures/thesis/validate.mjs";

const vectors = JSON.parse(readFileSync(new URL("./fixtures/thesis/fixtures/signing/admin-api-v1.json", import.meta.url), "utf8"));

for (const vector of vectors.vectors) {
  test(`vector: ${vector.name}`, () => {
    assert.equal(signingMessage(vector.request), vector.expected_message);
    assert.equal(signRequest(vectors.secret, vector.request), vector.expected_signature);
    assert.equal(signRequest(vectors.secret, vector.request), referenceSign(vectors.secret, vector.request));
    assert.equal(signingMessage(vector.request), referenceMessage(vector.request));
    assert.ok(signatureMatches(vectors.secret, vector.request, vector.expected_signature));
  });
}

test("a changed field or a wrong secret breaks the signature", () => {
  const { request, expected_signature: expected } = vectors.vectors[3];
  for (const change of [{ path: "/api/thesis/v1/users/u_43/ban" }, { role: "superadmin" }, { pii: true }, { body: "{}" }, { idempotencyKey: "idem-other-key" }, { method: "PUT" }, { actor: "x@example.com" }, { actorSlackId: "" }, { query: "a=1" }]) {
    assert.equal(signatureMatches(vectors.secret, { ...request, ...change }, expected), false, JSON.stringify(change));
  }
  assert.equal(signatureMatches("another-secret-value-1234", request, expected), false);
  assert.equal(signatureMatches(vectors.secret, request, expected.toUpperCase()), false);
  assert.equal(signatureMatches(vectors.secret, request, undefined), false);
});

test("canonical query", () => {
  assert.equal(canonicalQuery(""), "");
  assert.equal(canonicalQuery("?b=2&a=1&&"), "a=1&b=2");
  assert.equal(canonicalQuery("q=a+b"), "q=a%2Bb");
  assert.equal(canonicalQuery("q=a%20b&flag"), "flag=&q=a%20b");
  assert.equal(canonicalQuery("q=%C3%A9&q=a"), "q=%C3%A9&q=a");
  assert.equal(canonicalQuery("x=%ZZ"), "x=%25ZZ");
});

test("secrets parse as key id and secret pairs", () => {
  const secrets = parseSecrets("k1:aaaaaaaaaaaaaaaa, k2:bbbb:cccc ,bad,:x,k3:");
  assert.deepEqual([...secrets], [["k1", "aaaaaaaaaaaaaaaa"], ["k2", "bbbb:cccc"]]);
  assert.equal(parseSecrets("").size, 0);
  assert.equal(parseSecrets(undefined).size, 0);
});

test("headers are validated strictly", () => {
  const good = {
    "x-thesis-key-id": "k1",
    "x-thesis-timestamp": "1765540800",
    "x-thesis-nonce": "n0nce-AAAAAAAAAAAAAAAAAA",
    "x-thesis-actor": "a@example.com",
    "x-thesis-actor-slack-id": "U0123ABCD",
    "x-thesis-role": "admin",
    "x-thesis-pii": "0",
    "x-thesis-signature": `v1=${"a".repeat(64)}`,
  };
  assert.ok(readSigningHeaders(good));
  assert.equal(readSigningHeaders({ ...good, "x-thesis-actor-slack-id": undefined }).actorSlackId, "");
  for (const bad of [
    { "x-thesis-key-id": "bad key" },
    { "x-thesis-timestamp": "17655e4" },
    { "x-thesis-timestamp": "-5" },
    { "x-thesis-nonce": "short" },
    { "x-thesis-actor": "" },
    { "x-thesis-role": "owner" },
    { "x-thesis-pii": "true" },
    { "x-thesis-signature": `v1=${"A".repeat(64)}` },
    { "x-thesis-signature": "a".repeat(64) },
    { "x-thesis-actor-slack-id": "U 1" },
  ]) {
    assert.equal(readSigningHeaders({ ...good, ...bad }), null, JSON.stringify(bad));
  }
});

test("the timestamp window is 300 seconds each way", () => {
  assert.ok(timestampFresh(1000, 1300));
  assert.ok(timestampFresh(1300, 1000));
  assert.equal(timestampFresh(1000, 1301), false);
  assert.equal(timestampFresh(1301, 1000), false);
});

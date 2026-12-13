import "./_db-guard.mjs";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createServer } from "node:http";

delete process.env.NODE_ENV;
process.env.SESSION_SECRET = "x".repeat(40);
process.env.THESIS_ADMIN_SECRETS = "ksec:sec_test_admin_secret_value_0123456789";
process.env.THESIS_SIGNING_SECRET = "h".repeat(40);
process.env.THESIS_WEBHOOK_SECRET = "w".repeat(40);
process.env.REVIEW_PROVIDER = "thesis";
process.env.ADMIN_SLACK_IDS = "UFAKESEC001";

const { thesisAdminHandler } = await import("../server/thesis/admin-api.mjs");
const { handleWebhook, verifyDelivery } = await import("../server/thesis/webhook.mjs");
const { thesisRoute } = await import("../server/thesis-hours.mjs");
const { isOwner } = await import("../server/owner.mjs");

const servers = [];
async function listen(handler) {
  const server = createServer((req, res) => handler(req, res).catch(() => res.writeHead(500).end()));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  return `http://127.0.0.1:${server.address().port}`;
}

after(() => servers.forEach((server) => server.close()));

const FFFD = Buffer.from([0xef, 0xbf, 0xbd]);
const withBytes = (middle) => Buffer.concat([Buffer.from('{"event":"x","note":"'), middle, Buffer.from('"}')]);

test("the webhook signature covers the raw bytes, not their decoded text", () => {
  const stamp = String(Math.floor(Date.now() / 1000));
  const signed = withBytes(FFFD);
  const signature = createHmac("sha256", "s".repeat(40)).update(Buffer.concat([Buffer.from(`${stamp}.d1.`), signed])).digest("hex");
  const headers = { "x-ari-timestamp": stamp, "x-ari-delivery-id": "d1", "x-ari-signature": signature };
  assert.deepEqual(verifyDelivery({ headers, rawBody: signed, secret: "s".repeat(40) }), { timestamp: stamp, deliveryId: "d1" });
  assert.throws(() => verifyDelivery({ headers, rawBody: withBytes(Buffer.from([0xff])), secret: "s".repeat(40) }), { code: "invalid_signature" });
});

test("the Thesis hours signature covers the raw bytes, not their decoded text", async () => {
  const base = await listen(thesisRoute);
  const stamp = Math.floor(Date.now() / 1000);
  const signed = Buffer.concat([Buffer.from('{"maker":{"slack_id":"UFAKESEC002"},"projects":["a'), FFFD, Buffer.from('"],"start":"2026-01-01","end":"2026-01-02"}')]);
  const sent = Buffer.concat([Buffer.from('{"maker":{"slack_id":"UFAKESEC002"},"projects":["a'), Buffer.from([0xff]), Buffer.from('"],"start":"2026-01-01","end":"2026-01-02"}')]);
  const signature = createHmac("sha256", process.env.THESIS_SIGNING_SECRET).update(Buffer.concat([Buffer.from(`${stamp}.`), signed])).digest("hex");
  const res = await fetch(`${base}/`, { method: "POST", headers: { "content-type": "application/json", "x-ari-timestamp": String(stamp), "x-ari-signature": signature }, body: sent });
  assert.equal(res.status, 401);
});

test("the admin API signature covers the raw bytes, not their decoded text", async () => {
  const { signRequest } = await import("../server/thesis/signing.mjs");
  const base = await listen((req, res) => thesisAdminHandler(req, res, new URL(req.url, "http://localhost")));
  const path = "/api/thesis/v1/users/UFAKESEC003/unban";
  const signed = Buffer.concat([Buffer.from('{"x":"'), FFFD, Buffer.from('"}')]);
  const sent = Buffer.concat([Buffer.from('{"x":"'), Buffer.from([0xff]), Buffer.from('"}')]);
  const request = { timestamp: Math.floor(Date.now() / 1000), keyId: "ksec", actor: "a@example.com", actorSlackId: "", role: "admin", pii: false, nonce: "n-0123456789abcdefABCD", method: "POST", path, query: "", idempotencyKey: "idem-0123456789", body: signed };
  const res = await fetch(`${base}${path}`, {
    method: "POST",
    headers: {
      "x-thesis-key-id": "ksec",
      "x-thesis-timestamp": String(request.timestamp),
      "x-thesis-nonce": request.nonce,
      "x-thesis-actor": request.actor,
      "x-thesis-role": "admin",
      "x-thesis-pii": "0",
      "idempotency-key": request.idempotencyKey,
      "x-thesis-signature": signRequest("sec_test_admin_secret_value_0123456789", request),
      "content-type": "application/json",
    },
    body: sent,
  });
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error.code, "bad_signature");
});

test("unsigned floods from one address are rate limited before any body is read", async () => {
  const admin = await listen((req, res) => thesisAdminHandler(req, res, new URL(req.url, "http://localhost")));
  const hooks = await listen(handleWebhook);
  const hours = await listen(thesisRoute);
  const statuses = async (url, count) => {
    const seen = new Set();
    for (let i = 0; i < count; i++) seen.add((await fetch(url, { method: "POST", body: "{}" })).status);
    return seen;
  };
  assert.ok((await statuses(`${admin}/api/thesis/v1/users`, 1250)).has(429));
  assert.ok((await statuses(`${hooks}/`, 1250)).has(429));
  assert.ok((await statuses(`${hours}/`, 650)).has(429));
});

test("a Thesis request never gains owner powers from an owner's Slack id", () => {
  assert.equal(isOwner({ slackId: "UFAKESEC001" }), true);
  assert.equal(isOwner({ slackId: "UFAKESEC001", via: "thesis", thesisSuperadmin: false }), false);
  assert.equal(isOwner({ slackId: "UFAKESEC999", via: "thesis", thesisSuperadmin: true }), true);
});

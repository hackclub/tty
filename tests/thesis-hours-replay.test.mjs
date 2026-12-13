import "./_db-guard.mjs";
import { ensureSchema } from "./_schema.mjs";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createHmac } from "node:crypto";

delete process.env.NODE_ENV;
process.env.SESSION_SECRET = "x".repeat(40);
process.env.THESIS_SIGNING_SECRET = "t".repeat(40);

const { thesisRoute, replayStore } = await import("../server/thesis-hours.mjs");
const { appStore } = await import("../server/app-store.mjs");

let server;
let base;
let db;

await ensureSchema();

before(async () => {
  db = await appStore.db();
  await replayStore.reset();
  server = createServer((req, res) => thesisRoute(req, res).catch(() => res.writeHead(500).end()));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await replayStore.reset();
  server.close();
});

const sign = (raw, stamp) => createHmac("sha256", process.env.THESIS_SIGNING_SECRET).update(`${stamp}.${raw}`).digest("hex");
const raw = JSON.stringify({ maker: { slack_id: "UFAKEREPLAY1" }, projects: ["a"], start: "2026-01-01", end: "2026-01-02" });

async function post(stamp) {
  return fetch(`${base}/`, { method: "POST", headers: { "content-type": "application/json", "x-ari-timestamp": String(stamp), "x-ari-signature": sign(raw, stamp) }, body: raw });
}

test("a seen signature is a replay, and it is stored in the database", async () => {
  const stamp = Math.floor(Date.now() / 1000);
  const first = await post(stamp);
  assert.equal(first.status, 200);
  assert.equal((await first.json()).state, "unknown_user");
  const again = await post(stamp);
  assert.equal(again.status, 401);
  assert.deepEqual(await again.json(), { error: "unauthorized" });
  const stored = await db.query("SELECT 1 FROM thesis_hours_replays WHERE signature = $1", [sign(raw, stamp)]);
  assert.equal(stored.rows.length, 1);
});

test("concurrent deliveries of one signature let exactly one through", async () => {
  const stamp = Math.floor(Date.now() / 1000) - 5;
  const answers = await Promise.all(Array.from({ length: 8 }, () => post(stamp)));
  const statuses = answers.map((res) => res.status).sort();
  assert.deepEqual(statuses, [200, 401, 401, 401, 401, 401, 401, 401]);
});

test("a row older than the window is reusable and gets pruned", async () => {
  const signature = "a".repeat(64);
  await db.query("INSERT INTO thesis_hours_replays (signature, seen_at) VALUES ($1, now() - interval '601 seconds')", [signature]);
  assert.equal(await replayStore.claim(signature), true);
  assert.equal(await replayStore.claim(signature), false);
});

test("a database failure refuses the request instead of letting it through", async () => {
  const real = replayStore.claim;
  replayStore.claim = async () => {
    throw new Error("down");
  };
  try {
    const res = await post(Math.floor(Date.now() / 1000) - 10);
    assert.equal(res.status, 503);
  } finally {
    replayStore.claim = real;
  }
});

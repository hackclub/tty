import "./_db-guard.mjs";
import { ensureSchema } from "./_schema.mjs";
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createHmac } from "node:crypto";

delete process.env.NODE_ENV;
process.env.SESSION_SECRET = "x".repeat(40);
const SECRET = "t".repeat(40);
const MAKER = "UFAKETHS001";

const { thesisRoute, replayStore } = await import("../server/thesis-hours.mjs");
const replays = new Set();
replayStore.claim = async (signature) => !replays.has(signature) && Boolean(replays.add(signature));
const resetThesisReplays = () => replays.clear();
const { hackatimeStore } = await import("../server/hackatime-store.mjs");
const { rsvpStore } = await import("../server/rsvp-store.mjs");

const originals = {};
let site;
let upstream;
let base;
let upstreamBase;
let stored;
let rsvps;
let hackatimeAnswer;
let upstreamCalls;

await ensureSchema();

before(async () => {
  for (const name of ["get", "remove", "save", "slackIdForHackatimeId"]) originals[name] = hackatimeStore[name];
  originals.rsvpGet = rsvpStore.get;
  site = createServer((req, res) => thesisRoute(req, res).catch(() => res.writeHead(500).end()));
  upstream = createServer((req, res) => {
    upstreamCalls.push(new URL(req.url, "http://x"));
    const answer = hackatimeAnswer(req);
    res.writeHead(answer.status, { "content-type": "application/json" });
    res.end(JSON.stringify(answer.body));
  });
  await Promise.all([new Promise((r) => site.listen(0, "127.0.0.1", r)), new Promise((r) => upstream.listen(0, "127.0.0.1", r))]);
  base = `http://127.0.0.1:${site.address().port}/api/thesis/hackatime`;
  upstreamBase = `http://127.0.0.1:${upstream.address().port}`;
  process.env.HACKATIME_URL = upstreamBase;
});

after(() => {
  Object.assign(hackatimeStore, Object.fromEntries(["get", "remove", "save", "slackIdForHackatimeId"].map((name) => [name, originals[name]])));
  rsvpStore.get = originals.rsvpGet;
  site.close();
  upstream.close();
});

beforeEach(() => {
  process.env.THESIS_SIGNING_SECRET = SECRET;
  resetThesisReplays();
  upstreamCalls = [];
  stored = new Map([[MAKER, { accessToken: "tok", refreshToken: null, expiresAt: null, hackatimeUserId: 4242 }]]);
  rsvps = new Set([MAKER]);
  hackatimeAnswer = () => ({
    status: 200,
    body: { projects: [{ name: "Alpha", total_seconds: 3600 }, { name: "beta", total_seconds: 90 }, { name: "secret-other", total_seconds: 999 }] },
  });
  hackatimeStore.get = async (id) => stored.get(id) ?? null;
  hackatimeStore.remove = async (id) => void stored.delete(id);
  hackatimeStore.save = async () => {};
  hackatimeStore.slackIdForHackatimeId = async (id) => ([...stored].find(([, row]) => String(row.hackatimeUserId) === id) ?? [null])[0];
  rsvpStore.get = async (id) => (rsvps.has(id) ? { slackId: id } : null);
});

const body = (extra = {}) => JSON.stringify({ maker: { slack_id: MAKER }, projects: ["alpha", "BETA"], start: "2026-01-01", end: "2026-01-31", ...extra });
const sign = (raw, stamp, secret = SECRET) => createHmac("sha256", secret).update(`${stamp}.${raw}`).digest("hex");
const now = () => Math.floor(Date.now() / 1000);

async function post(raw, { stamp = now(), signature, secret } = {}) {
  return fetch(base, {
    method: "POST",
    headers: { "content-type": "application/json", "x-ari-timestamp": String(stamp), "x-ari-signature": signature ?? sign(raw, stamp, secret) },
    body: raw,
  });
}

test("a good signature returns only the requested projects, as requested", async () => {
  const res = await post(body());
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {
    state: "ok",
    projects: [
      { name: "alpha", seconds: 3600, days: null, ai_seconds: null },
      { name: "BETA", seconds: 90, days: null, ai_seconds: null },
    ],
  });
});

test("a requested project with no time comes back as zero", async () => {
  const res = await post(body({ projects: ["nothing-here"] }));
  assert.deepEqual((await res.json()).projects, [{ name: "nothing-here", seconds: 0, days: null, ai_seconds: null }]);
});

test("the window sent to Hackatime is the requested one, end inclusive", async () => {
  await post(body());
  const call = upstreamCalls.find((url) => url.pathname === "/api/v1/authenticated/projects");
  assert.equal(call.searchParams.get("start_date"), "2026-01-01T00:00:00.000Z");
  assert.equal(call.searchParams.get("end_date"), "2026-02-01T00:00:00.000Z");
  assert.equal(call.searchParams.get("projects"), null);
});

test("a bad signature is refused", async () => {
  const raw = body();
  assert.equal((await post(raw, { secret: "w".repeat(40) })).status, 401);
  assert.equal((await post(raw, { signature: "0".repeat(64) })).status, 401);
  assert.equal((await post(raw, { signature: "zz" })).status, 401);
});

test("a tampered body is refused", async () => {
  const raw = body();
  const stamp = now();
  const res = await post(body({ projects: ["other"] }), { stamp, signature: sign(raw, stamp) });
  assert.equal(res.status, 401);
});

test("stale and future timestamps are refused", async () => {
  assert.equal((await post(body(), { stamp: now() - 301 })).status, 401);
  assert.equal((await post(body({ projects: ["a"] }), { stamp: now() + 301 })).status, 401);
  assert.equal((await post(body({ projects: ["b"] }), { stamp: now() - 200 })).status, 200);
});

test("a timestamp that is not an integer is refused", async () => {
  const raw = body();
  assert.equal((await post(raw, { stamp: "12.5", signature: sign(raw, "12.5") })).status, 401);
});

test("a signature seen inside the window is a replay", async () => {
  const raw = body();
  const stamp = now();
  assert.equal((await post(raw, { stamp })).status, 200);
  const again = await post(raw, { stamp });
  assert.equal(again.status, 401);
  assert.deepEqual(await again.json(), { error: "unauthorized" });
});

test("a blank secret turns the route off with a plain 404", async () => {
  process.env.THESIS_SIGNING_SECRET = "";
  const res = await post(body());
  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), { error: "not found" });
});

test("an unknown maker is unknown_user, by slack id, hackatime id and email", async () => {
  for (const maker of [{ slack_id: "UFAKETHS999" }, { hackatime_id: "999" }, { email: "someone@example.com" }]) {
    const res = await post(body({ maker }));
    assert.deepEqual(await res.json(), { state: "unknown_user", projects: [] });
  }
  assert.deepEqual(upstreamCalls, []);
});

test("a maker found by hackatime id is read", async () => {
  const res = await post(body({ maker: { hackatime_id: "4242" } }));
  assert.equal((await res.json()).state, "ok");
});

test("a maker with no stored token is not_linked", async () => {
  stored.clear();
  const res = await post(body());
  assert.deepEqual(await res.json(), { state: "not_linked", projects: [] });
});

test("a rejected token with no refresh is token_expired", async () => {
  hackatimeAnswer = () => ({ status: 401, body: {} });
  const res = await post(body());
  assert.deepEqual(await res.json(), { state: "token_expired", projects: [] });
});

test("a forbidden token is token_expired", async () => {
  hackatimeAnswer = () => ({ status: 403, body: {} });
  assert.deepEqual(await (await post(body())).json(), { state: "token_expired", projects: [] });
});

test("an expired token that cannot refresh is token_expired", async () => {
  stored.set(MAKER, { accessToken: "tok", refreshToken: "r", expiresAt: new Date(Date.now() - 1000), hackatimeUserId: 4242 });
  hackatimeAnswer = () => ({ status: 400, body: {} });
  assert.deepEqual(await (await post(body())).json(), { state: "token_expired", projects: [] });
});

test("a Hackatime failure is a 502 with no detail", async () => {
  hackatimeAnswer = () => ({ status: 500, body: { leak: "x" } });
  const res = await post(body());
  assert.equal(res.status, 502);
  assert.deepEqual(await res.json(), { error: "hackatime_unavailable" });
});

test("window and project limits", async () => {
  const bad = [
    { start: "2026-02-01", end: "2026-01-01" },
    { start: "2025-01-01", end: "2026-12-31" },
    { start: "2026-02-30", end: "2026-03-01" },
    { start: "2026-1-1", end: "2026-01-31" },
    { projects: [] },
    { projects: Array.from({ length: 21 }, (_, i) => `p${i}`) },
    { projects: ["ok", ""] },
    { projects: [3] },
    { maker: "U1" },
  ];
  for (const change of bad) assert.equal((await post(body(change))).status, 400, JSON.stringify(change));
  assert.equal((await post(body({ start: "2025-01-01", end: "2026-02-04" }))).status, 200);
  assert.equal((await post(body({ start: "2026-03-05", end: "2026-03-05", projects: ["alpha"] }))).status, 200);
});

test("invalid json and oversized bodies", async () => {
  const garbage = "{nope";
  const res = await post(garbage);
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: "invalid_json" });
  const big = body({ pad: "x".repeat(17 * 1024) });
  assert.equal((await post(big)).status, 413);
});

test("only POST is accepted", async () => {
  assert.equal((await fetch(base)).status, 405);
});

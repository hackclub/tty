import "./_db-guard.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createBeacon, aggregateTraffic, insertEvent, purgeRawTraffic, trafficDb, visitorHash } from "../server/traffic.mjs";

const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/126.0 Safari/537.36";
const MOBILE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148";

async function serve(options) {
  const rows = [];
  const beacon = createBeacon({ sink: async (row) => void rows.push(row), ...options });
  const server = createServer((req, res) => void beacon(req, res));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const origin = `http://127.0.0.1:${port}`;
  const post = (body, headers = {}) =>
    fetch(`${origin}/api/t`, {
      method: "POST",
      headers: { origin, "content-type": "application/json", "user-agent": UA, ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  return { rows, post, origin, close: () => server.close() };
}

test("records a page view without raw identifiers", async () => {
  const s = await serve();
  const res = await s.post(
    { e: "view", p: "/Guides/Start-Here?x=1", q: "?utm_source=Slack&utm_medium=social&utm_campaign=launch&ref=abcd1234&token=secret", r: "https://www.news.ycombinator.com/item?id=1" },
    { "x-forwarded-for": "203.0.113.9", "cf-ipcountry": "de" },
  );
  assert.equal(res.status, 204);
  assert.equal(s.rows.length, 1);
  const row = s.rows[0];
  assert.equal(row.path, "/guides/start-here");
  assert.equal(row.utmSource, "slack");
  assert.equal(row.utmCampaign, "launch");
  assert.equal(row.hasRef, true);
  assert.equal(row.refHost, "news.ycombinator.com");
  assert.equal(row.country, "DE");
  assert.equal(row.device, "desktop");
  assert.equal(row.loggedIn, false);
  assert.match(row.visitor, /^[0-9a-f]{16}$/);
  const dump = JSON.stringify(row);
  for (const secret of ["203.0.113.9", "Mozilla", "secret", "abcd1234", "item?id"]) assert.ok(!dump.includes(secret), `row leaks ${secret}`);
  s.close();
});

test("no country without a header, mobile detection, own host referrer dropped", async () => {
  const s = await serve();
  await s.post({ e: "view", p: "/", r: `${s.origin}/shop` }, { "user-agent": MOBILE_UA });
  assert.equal(s.rows[0].country, null);
  assert.equal(s.rows[0].device, "mobile");
  assert.equal(s.rows[0].refHost, null);
  s.close();
});

test("honours Do Not Track and Global Privacy Control", async () => {
  const s = await serve();
  assert.equal((await s.post({ e: "view", p: "/" }, { dnt: "1" })).status, 204);
  assert.equal((await s.post({ e: "view", p: "/" }, { "sec-gpc": "1" })).status, 204);
  assert.equal(s.rows.length, 0);
  s.close();
});

test("filters bots and missing user agents", async () => {
  const s = await serve();
  for (const ua of ["Googlebot/2.1", "curl/8.0", "Mozilla/5.0 HeadlessChrome/126", "python-requests/2.31", ""]) {
    assert.equal((await s.post({ e: "view", p: "/" }, { "user-agent": ua })).status, 204);
  }
  assert.equal(s.rows.length, 0);
  s.close();
});

test("same origin only, small json only, known events only", async () => {
  const s = await serve();
  assert.equal((await s.post({ e: "view", p: "/" }, { origin: "https://evil.example" })).status, 403);
  assert.equal((await fetch(`${s.origin}/api/t`, { method: "POST", headers: { "user-agent": UA }, body: "{}" })).status, 403);
  assert.equal((await s.post("not json")).status, 400);
  assert.equal((await s.post({ e: "purchase", p: "/" })).status, 400);
  const big = await s.post({ e: "view", p: "/", q: "x".repeat(5000) }).then((r) => r.status).catch(() => "reset");
  assert.ok(big === 400 || big === "reset");
  assert.equal((await fetch(`${s.origin}/api/t`, { headers: { origin: s.origin } })).status, 405);
  assert.equal(s.rows.length, 0);
  s.close();
});

test("terminal commands keep only a plain command name", async () => {
  const s = await serve();
  await s.post({ e: "terminal_command", a: "prizes", p: "/terminal" });
  await s.post({ e: "terminal_command", a: "auth login secret", p: "/terminal" });
  await s.post({ e: "terminal_command", a: "../../etc", p: "/terminal" });
  await s.post({ e: "shop_region_changed", a: "narnia", p: "/shop" });
  await s.post({ e: "shop_region_changed", a: "gb", p: "/shop" });
  assert.deepEqual(s.rows.map((r) => r.arg), ["prizes", "gb"]);
  s.close();
});

test("unknown paths collapse and cannot fan out", async () => {
  const s = await serve();
  await s.post({ e: "view", p: "/a/b/c/d" });
  await s.post({ e: "view", p: "/<script>" });
  assert.deepEqual(s.rows.map((r) => r.path), ["/a/b", "/other"]);
  s.close();
});

test("rate limits per IP", async () => {
  const s = await serve({ limit: 3 });
  const statuses = [];
  for (let i = 0; i < 5; i++) statuses.push((await s.post({ e: "view", p: "/" }, { "x-forwarded-for": "198.51.100.7" })).status);
  assert.deepEqual(statuses, [204, 204, 204, 429, 429]);
  assert.equal((await s.post({ e: "view", p: "/" }, { "x-forwarded-for": "198.51.100.8" })).status, 204);
  s.close();
});

test("visitor hash is stable within a day and rotates across days", () => {
  const a = visitorHash("1.2.3.4", UA, new Date("2026-12-01T10:00:00Z"));
  assert.equal(a, visitorHash("1.2.3.4", UA, new Date("2026-12-01T23:00:00Z")));
  assert.notEqual(a, visitorHash("1.2.3.5", UA, new Date("2026-12-01T10:00:00Z")));
  assert.notEqual(a, visitorHash("1.2.3.4", UA, new Date("2026-12-02T10:00:00Z")));
});

test("aggregation and 30 day retention", { skip: !process.env.DATABASE_URL }, async () => {
  const db = await trafficDb();
  const mark = "TESTTRAFFIC";
  const old = new Date(Date.now() - 45 * 86_400_000);
  const day = old.toISOString().slice(0, 10);
  const recent = new Date(Date.now() - 2 * 86_400_000);
  const cleanup = async () => {
    await db.query("DELETE FROM traffic_events WHERE visitor LIKE $1", [`${mark}%`]);
    await db.query("DELETE FROM traffic_daily WHERE day = $1::date AND key IN ('/test-old', '/test-new')", [day]);
  };
  await cleanup();
  try {
    await insertEvent({ at: old, kind: "view", name: "view", path: "/test-old", device: "desktop", visitor: `${mark}1` });
    await insertEvent({ at: old, kind: "view", name: "view", path: "/test-old", device: "desktop", visitor: `${mark}1` });
    await insertEvent({ at: old, kind: "view", name: "view", path: "/test-old", device: "mobile", visitor: `${mark}2` });
    await insertEvent({ at: recent, kind: "view", name: "view", path: "/test-new", device: "mobile", visitor: `${mark}3` });
    const runs = await Promise.all([aggregateTraffic(), aggregateTraffic(), aggregateTraffic()]);
    assert.ok(runs.some((run) => !run.skipped));
    const old1 = await db.query("SELECT views, visitors FROM traffic_daily WHERE day = $1::date AND metric = 'page' AND key = '/test-old'", [day]);
    assert.deepEqual(old1.rows[0], { views: 3, visitors: 2 });
    const purged = await purgeRawTraffic();
    assert.ok(purged >= 3);
    const raw = await db.query("SELECT count(*)::int AS n FROM traffic_events WHERE visitor LIKE $1", [`${mark}%`]);
    assert.equal(raw.rows[0].n, 1);
    const kept = await db.query("SELECT views FROM traffic_daily WHERE day = $1::date AND metric = 'page' AND key = '/test-old'", [day]);
    assert.equal(kept.rows[0].views, 3);
    const columns = await db.query("SELECT column_name FROM information_schema.columns WHERE table_name = 'traffic_events'");
    const names = columns.rows.map((r) => r.column_name);
    for (const banned of ["ip", "user_agent", "ua", "address"]) assert.ok(!names.includes(banned));
  } finally {
    await cleanup();
    await aggregateTraffic();
    await db.end?.();
  }
});

import "./_db-guard.mjs";
import { ensureSchema } from "./_schema.mjs";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";

for (const file of [".env.local", ".env"]) if (existsSync(file)) process.loadEnvFile(file);
for (const key of ["SLACK_BOT_TOKEN", "SLACK_APP_TOKEN", "HACKATIME_CLIENT_ID", "HACKATIME_CLIENT_SECRET", "UNIFIED_AIRTABLE_API_KEY", "HACKCLUB_CDN_API_KEY"]) delete process.env[key];
process.env.SLACK_SYNC = "off";
process.env.UNIFIED_SYNC = "off";
delete process.env.NODE_ENV;
const SECRET = "tas_test_fulfil_5Rk2pWq8vNx3LcYb7Hd1sJm0";
const KEY = "kthfA";
process.env.THESIS_ADMIN_SECRETS = `${KEY}:${SECRET}`;

const { appStore } = await import("../server/app-store.mjs");
const { adminStore } = await import("../server/admin-store.mjs");
const { listPrizes } = await import("../server/prize-store.mjs");
const { THESIS_PREFIX, thesisAdminHandler } = await import("../server/thesis/admin-api.mjs");
const { thesisAdminDb } = await import("../server/thesis/admin-db.mjs");
const { buildWindow } = await import("../server/thesis/order-window.mjs");
const { identityStore } = await import("../server/identity-store.mjs");
const { csvCell, purposeForGrantItem } = await import("../server/thesis/grant-export.mjs");
const { sign, validate } = await import("./fixtures/thesis/validate.mjs");

const MAKER = "UFAKETHF01";
const ADMIN = "UFAKETHFA1";
const OWNER = "UFAKETHFO1";
const SLUG = "ths-ful-kit";

let server;
let base;
let db;

async function cleanup() {
  await db.query("DELETE FROM orders WHERE slack_id LIKE 'UFAKETHF%'");
  await db.query("DELETE FROM prizes WHERE slug LIKE 'ths-ful-%'");
  await db.query("DELETE FROM admin_log WHERE actor_slack_id LIKE 'UFAKETHF%' OR user_slack_id LIKE 'UFAKETHF%'");
  await db.query("DELETE FROM projects WHERE slack_id LIKE 'UFAKETHF%'");
  await db.query("DELETE FROM rsvps WHERE slack_id LIKE 'UFAKETHF%'");
  await db.query("DELETE FROM identities WHERE slack_id LIKE 'UFAKETHF%'");
  await db.query("DELETE FROM thesis_nonces WHERE key_id = $1", [KEY]);
  await db.query("DELETE FROM thesis_idempotency WHERE key_id = $1", [KEY]);
}

await ensureSchema();

before(async () => {
  db = await adminStore.db();
  await thesisAdminDb();
  await Promise.all([listPrizes({ includeInactive: true }), appStore.db(), identityStore.db()]);
  await cleanup();
  server = createServer((req, res) => {
    thesisAdminHandler(req, res, new URL(req.url, "http://localhost")).catch(() => res.writeHead(500).end());
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  for (const [id, name] of [[MAKER, "thfmaker"], [ADMIN, "thfadmin"], [OWNER, "thfowner"]]) {
    await db.query("INSERT INTO rsvps (slack_id, name, sub, name_source, name_rule, name_checked_at) VALUES ($1, $2, '', 'slack', 'display', now())", [id, name]);
  }
  await db.query("INSERT INTO prizes (slug, name, description, category, value_cents) VALUES ($1, 'Fulfilment kit', '', 'Hardware', 1000)", [SLUG]);
  await db.query(
    "INSERT INTO projects (slack_id, name, description, code_url, demo_url, status, approved_hours, approved_shells) VALUES ($1, 'ths-ful', '', 'https://github.com/x/y', 'https://x.y', 'approved', 50, 500)",
    [MAKER],
  );
});

after(async () => {
  await cleanup();
  await new Promise((resolve) => server.close(resolve));
});

let counter = 0;
const nonce = () => `f${Date.now()}${++counter}${randomBytes(6).toString("hex")}`.padEnd(22, "x");

async function call(method, path, { query = "", body, role = "admin", idem, pii = false } = {}) {
  const payload = body === undefined ? "" : JSON.stringify(body);
  const slackId = role === "superadmin" ? OWNER : ADMIN;
  const email = role === "superadmin" ? "owner-fulfil@example.com" : "admin-fulfil@example.com";
  const idempotencyKey = idem ?? (method === "GET" ? "" : `idem-${nonce()}`);
  const request = { timestamp: Math.floor(Date.now() / 1000), keyId: KEY, actor: email, actorSlackId: slackId, role, pii, nonce: nonce(), method, path: `${THESIS_PREFIX}${path}`, query, idempotencyKey, body: payload };
  const out = await fetch(`${base}${request.path}${query ? `?${query}` : ""}`, {
    method,
    headers: {
      "x-thesis-key-id": KEY,
      "x-thesis-timestamp": String(request.timestamp),
      "x-thesis-nonce": request.nonce,
      "x-thesis-actor": email,
      "x-thesis-actor-slack-id": slackId,
      "x-thesis-role": role,
      "x-thesis-pii": pii ? "1" : "0",
      ...(idempotencyKey && { "idempotency-key": idempotencyKey }),
      "x-thesis-signature": sign(SECRET, request),
      ...(payload && { "content-type": "application/json" }),
    },
    body: payload || undefined,
  });
  const text = await out.text();
  return { status: out.status, headers: out.headers, text, body: text ? JSON.parse(text) : null };
}

const ok = (response, status = 200) => assert.equal(response.status, status, response.text);
const schema = (name, value) => assert.deepEqual(validate(`admin-api-v1#/$defs/${name}`, value), []);
const order = async ({ daysAgo = 0, region = "us", status = "pending", slackId = MAKER } = {}) =>
  String(
    (
      await db.query(
        "INSERT INTO orders (slack_id, prize, prize_name, quantity, hours, value_cents, region, status, created_at) VALUES ($1, $2, 'Fulfilment kit', 1, 1, 100, $3, $4, now() - make_interval(days => $5::int)) RETURNING id",
        [slackId, SLUG, region, status, daysAgo],
      )
    ).rows[0].id,
  );

test("window maths: buckets, target and weekly series", () => {
  const now = new Date("2026-12-16T12:00:00Z");
  const ago = (d) => new Date(now - d * 86_400_000);
  const placed = ago(8);
  const result = buildWindow({
    now,
    weeks: 4,
    targetDays: 14,
    openCreatedAt: [0.5, 3, 13.9, 14, 45].map(ago),
    placedAt: [placed],
    fulfilled: [10, 20, 30].map((h) => ({ createdAt: placed, fulfilledAt: new Date(placed.getTime() + h * 3_600_000), by: ADMIN, byName: "thfadmin" })),
  });
  assert.deepEqual(result.open.buckets.map((b) => b.count), [1, 1, 1, 1, 1]);
  assert.equal(result.open.past_target, 2);
  assert.deepEqual(result.fulfilled, { count: 3, median_hours: 20, p90_hours: 28 });
  assert.deepEqual(result.series.map((r) => r.week), ["2026-11-23", "2026-11-30", "2026-12-07", "2026-12-14"]);
  assert.deepEqual(result.series[2], { week: "2026-12-07", placed: 1, fulfilled: 3 });
  assert.deepEqual(result.fulfillers, [{ user: { id: ADMIN, slack_id: ADMIN, display_name: "thfadmin", avatar_url: null }, fulfilled: 3 }]);
});

test("filters by item, category, region and age", async () => {
  const old = await order({ daysAgo: 20, region: "us" });
  const fresh = await order({ daysAgo: 1, region: "eu" });
  const ids = async (query) => (await call("GET", "/orders", { query })).body.data.map((o) => o.id).filter((id) => id === old || id === fresh);
  assert.deepEqual(await ids("min_age_days=14&status=pending"), [old]);
  assert.deepEqual(await ids("region=eu&status=pending"), [fresh]);
  assert.deepEqual((await ids("category=Hardware&status=pending")).sort(), [old, fresh].sort());
  assert.deepEqual(await ids(`item=${SLUG}&min_age_days=14`), [old]);
  assert.deepEqual(await ids("category=Nothing"), []);
  const list = await call("GET", "/orders", { query: "category=Hardware&status=pending" });
  ok(list);
  schema("orderList", list.body);
  assert.equal(list.body.data[0].category, "Hardware");
  assert.equal(list.body.data[0].fulfilled_at, null);
  assert.equal((await call("GET", "/orders", { query: "min_age_days=-1" })).status, 400);
});

test("bulk fulfil: once per order, skips the rest, replays without side effects", async () => {
  await db.query("DELETE FROM orders WHERE slack_id LIKE 'UFAKETHF%'");
  const a = await order({ daysAgo: 3 });
  const b = await order({ daysAgo: 2 });
  const done = await order({ status: "fulfilled" });
  const own = await order({ slackId: ADMIN });
  const body = { ids: [a, b, done, own, "999999999"], note: "posted" };
  const first = await call("POST", "/orders/fulfil", { body, idem: "bulk-fulfil-key-1" });
  ok(first);
  schema("orderBulkFulfil", first.body);
  assert.deepEqual(first.body.fulfilled, [a, b]);
  assert.deepEqual(first.body.skipped.map((s) => s.id), [done, own, "999999999"]);
  const logs = async () => (await db.query("SELECT count(*)::int AS n FROM admin_log WHERE action = 'order.fulfil' AND target = ANY($1)", [[`order:${a}`, `order:${b}`]])).rows[0].n;
  assert.equal(await logs(), 2);
  const replay = await call("POST", "/orders/fulfil", { body, idem: "bulk-fulfil-key-1" });
  assert.equal(replay.headers.get("idempotent-replayed"), "true");
  assert.equal(await logs(), 2);
  const again = await call("POST", "/orders/fulfil", { body: { ids: [a] } });
  assert.deepEqual(again.body, { fulfilled: [], skipped: [{ id: a, reason: "Not pending, or your own order." }] });
  assert.equal((await call("POST", "/orders/fulfil", { body: { ids: [] } })).status, 400);
  assert.equal((await call("POST", "/orders/fulfil", { body: { ids: [a] }, role: "reviewer" })).status, 403);

  const list = await call("GET", "/orders", { query: "status=fulfilled" });
  const row = list.body.data.find((o) => o.id === a);
  schema("orderList", list.body);
  assert.ok(row.fulfilled_at);
  assert.deepEqual(row.fulfilled_by, { id: ADMIN, slack_id: ADMIN, display_name: "thfadmin", avatar_url: null });
});

test("window route validates and counts recorded fulfilments", async () => {
  const response = await call("GET", "/orders/window", { query: "target_days=7&weeks=4" });
  ok(response);
  schema("orderWindow", response.body);
  assert.equal(response.body.target_days, 7);
  const pending = (await db.query("SELECT coalesce(sum(quantity), 0)::int AS units, coalesce(sum(hours), 0)::numeric AS shells FROM orders WHERE status = 'pending'")).rows[0];
  assert.equal(response.body.open.units, pending.units);
  assert.deepEqual(response.body.open.cost, { amount: Number(pending.shells).toFixed(2), unit: "shells" });
  assert.ok(response.body.fulfilled.count >= 2);
  assert.ok(response.body.fulfillers.some((f) => f.user.id === ADMIN && f.fulfilled >= 2));
  assert.equal((await call("GET", "/orders/window", { query: "weeks=99" })).status, 400);
  assert.equal((await call("GET", "/orders/window", { role: "reviewer" })).status, 403);
});

test("grant csv cells and purposes match Embassy's buildGrantCsv", () => {
  assert.equal(purposeForGrantItem("$20 Domain credit (yearly)"), "Domain credit");
  assert.equal(purposeForGrantItem("5$ Steam card"), "Steam card");
  assert.equal(purposeForGrantItem("A very long prize name that keeps on going"), "A very long prize name that ke");
  assert.equal(csvCell("=HYPERLINK(1)"), "'=HYPERLINK(1)");
  assert.equal(csvCell('say "hi", ok'), '"say ""hi"", ok"');
});

test("grant export: digital prizes only, one row per maker and purpose, superadmin with pii only", async () => {
  await db.query("DELETE FROM orders WHERE slack_id LIKE 'UFAKETHF%'");
  await db.query("INSERT INTO prizes (slug, name, description, category, value_cents, physical) VALUES ('ths-ful-domain', '$20 Domain credit (yearly)', '', 'Digital', 2000, false), ('ths-ful-hw', 'Keyboard', '', 'Hardware', 4000, true)");
  await identityStore.save(MAKER, { firstName: "Mak", lastName: "Er", email: "maker-fulfil@example.com", verificationStatus: "verified", yswsEligible: true });
  const place = async (slackId, prize, name, value, daysAgo) =>
    String((await db.query("INSERT INTO orders (slack_id, prize, prize_name, quantity, hours, value_cents, status, created_at) VALUES ($1, $2, $3, 1, 1, $4, 'pending', now() - make_interval(days => $5::int)) RETURNING id", [slackId, prize, name, value, daysAgo])).rows[0].id);
  const d1 = await place(MAKER, "ths-ful-domain", "$20 Domain credit (yearly)", 2000, 5);
  const d2 = await place(MAKER, "ths-ful-domain", "$20 Domain credit (yearly)", 2000, 4);
  const hw = await place(MAKER, "ths-ful-hw", "Keyboard", 4000, 3);
  const own = await place(OWNER, "ths-ful-domain", "$20 Domain credit (yearly)", 2000, 2);

  assert.equal((await call("POST", "/grants/export", { body: { mark_fulfilled: false } })).status, 403);
  assert.equal((await call("POST", "/grants/export", { body: { mark_fulfilled: false }, role: "superadmin" })).status, 403);
  const reads = async () => (await db.query("SELECT count(*)::int AS n FROM admin_log WHERE action = 'identity.read' AND user_slack_id = $1", [MAKER])).rows[0].n;
  const before = await reads();
  const all = await call("POST", "/grants/export", { body: { mark_fulfilled: false, ids: [d1, d2, hw, own] }, role: "superadmin", pii: true });
  ok(all);
  schema("grantExport", all.body);
  assert.deepEqual(all.body.orders, [d1, d2]);
  assert.equal(
    all.body.csv,
    [
      "email,amount_cents,purpose,instructions,one_time_use,pre_authorization_required,invite_message,merchant_lock,category_lock,keyword_lock,banned_merchants,banned_categories",
      "maker-fulfil@example.com,4000,Domain credit,\"if anything goes wrong, ask in #tty\",false,true,Hack Club tty prize grant,,,,,",
    ].join("\r\n"),
  );
  assert.equal(await reads(), before + 1);

  const mark = { body: { mark_fulfilled: true, ids: [d1] }, role: "superadmin", pii: true, idem: "grant-export-mark-1" };
  const marked = await call("POST", "/grants/export", mark);
  ok(marked);
  assert.deepEqual(marked.body.orders, [d1]);
  const status = async (id) => (await db.query("SELECT status FROM orders WHERE id = $1", [id])).rows[0].status;
  assert.equal(await status(d1), "fulfilled");
  assert.equal(await status(d2), "pending");
  const replay = await call("POST", "/grants/export", mark);
  assert.equal(replay.headers.get("idempotent-replayed"), "true");
  assert.equal(replay.body.csv, marked.body.csv);
  const kept = (await db.query("SELECT response::text AS r FROM thesis_idempotency WHERE key_id = $1 AND idem_key = $2", [KEY, "grant-export-mark-1"])).rows[0].r;
  assert.doesNotMatch(kept, /@|amount_cents/);
  const after = await call("POST", "/grants/export", { body: { mark_fulfilled: true, ids: [d1] }, role: "superadmin", pii: true });
  assert.deepEqual(after.body.orders, []);
  assert.equal(after.body.csv.split("\r\n").length, 1);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM admin_log WHERE action = 'order.fulfil' AND target = $1", [`order:${d1}`])).rows[0].n, 1);

  await db.query("DELETE FROM identities WHERE slack_id = $1", [MAKER]);
  const missing = await call("POST", "/grants/export", { body: { mark_fulfilled: true, ids: [d2] }, role: "superadmin", pii: true });
  assert.equal(missing.status, 409);
  assert.doesNotMatch(missing.text, /@/);
  assert.equal(await status(d2), "pending");
  assert.equal((await call("POST", "/grants/export", { body: { mark_fulfilled: false, ids: [] }, role: "superadmin", pii: true })).status, 400);
});

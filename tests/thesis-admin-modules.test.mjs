import "./_db-guard.mjs";
import { ensureSchema } from "./_schema.mjs";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";

for (const file of [".env.local", ".env"]) if (existsSync(file)) process.loadEnvFile(file);
for (const key of ["SLACK_BOT_TOKEN", "SLACK_APP_TOKEN", "HACKATIME_CLIENT_ID", "HACKATIME_CLIENT_SECRET", "UNIFIED_AIRTABLE_API_KEY", "HACKCLUB_CDN_API_KEY"]) delete process.env[key];
process.env.SLACK_SYNC = "off";
process.env.UNIFIED_SYNC = "off";
delete process.env.NODE_ENV;
const SECRET = "tas_test_mods_8m2kQ9vXr4LwYc1Nf7Hb0sJd";
const KEY = "kthmA";
process.env.ADMIN_SLACK_IDS = [process.env.ADMIN_SLACK_IDS, "UFAKETHMO1"].filter(Boolean).join(",");
process.env.THESIS_ADMIN_SECRETS = `${KEY}:${SECRET}`;

const { appStore } = await import("../server/app-store.mjs");
const { adminStore } = await import("../server/admin-store.mjs");
const { listPrizes } = await import("../server/prize-store.mjs");
const { createPrize } = await import("../server/admin-prizes.mjs");
const { createPersonalToken, listTokens } = await import("../server/mcp/tokens.mjs");
const { team } = await import("../server/roles.mjs");
const { listChallenges } = await import("../server/challenges.mjs");
const { unifiedStore } = await import("../server/unified-store.mjs");
const { getReferralRewards } = await import("../server/settings.mjs");
const { getRates, setRates } = await import("../server/rates.mjs");
const { THESIS_PREFIX, thesisAdminHandler } = await import("../server/thesis/admin-api.mjs");
const { thesisAdminDb } = await import("../server/thesis/admin-db.mjs");
const { sign, validate } = await import("./fixtures/thesis/validate.mjs");

const MAKER = "UFAKETHM01";
const REFERRED = "UFAKETHM02";
const MEMBER = "UFAKETHM03";
const ADMIN = "UFAKETHMA1";
const OWNER = "UFAKETHMO1";
const SLUG = "ths-mod-prize";
const SLUG_B = "ths-mod-second";
const CHALLENGE = "ths-mod-challenge";
const CDN = "https://cdn.hackclub.com/ths-mod.png";

let server;
let base;
let db;
let originalRate;
let originalRewards;

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/thesis/fixtures/${name}`, import.meta.url), "utf8"));

async function cleanup() {
  await db.query("DELETE FROM prize_regions WHERE prize_id IN (SELECT id FROM prizes WHERE slug LIKE 'ths-mod-%')");
  await db.query("DELETE FROM prizes WHERE slug LIKE 'ths-mod-%'");
  await db.query("DELETE FROM challenges WHERE slug LIKE 'ths-mod-%'");
  await db.query("DELETE FROM referrals WHERE referrer_slack_id LIKE 'UFAKETHM%' OR referred_slack_id LIKE 'UFAKETHM%'");
  await db.query("DELETE FROM referral_codes WHERE slack_id LIKE 'UFAKETHM%'");
  await db.query("DELETE FROM mcp_tokens WHERE slack_id LIKE 'UFAKETHM%'");
  await db.query("DELETE FROM roles WHERE slack_id LIKE 'UFAKETHM%'");
  await db.query("DELETE FROM unified_pushes WHERE project_id IN (SELECT id FROM projects WHERE slack_id LIKE 'UFAKETHM%')");
  await db.query("DELETE FROM admin_log WHERE actor_slack_id LIKE 'UFAKETHM%' OR user_slack_id LIKE 'UFAKETHM%' OR actor_slack_id LIKE 'thesis:%'");
  await db.query("DELETE FROM projects WHERE slack_id LIKE 'UFAKETHM%'");
  await db.query("DELETE FROM rsvps WHERE slack_id LIKE 'UFAKETHM%'");
  await db.query("DELETE FROM thesis_nonces WHERE key_id = $1", [KEY]);
  await db.query("DELETE FROM thesis_idempotency WHERE key_id = $1", [KEY]);
}

await ensureSchema();

before(async () => {
  db = await adminStore.db();
  await thesisAdminDb();
  await Promise.all([listPrizes({ includeInactive: true }), appStore.db(), listTokens({ all: true }), team(), listChallenges(), unifiedStore.get("1"), getReferralRewards(), getRates()]);
  await cleanup();
  originalRate = (await getRates()).baseRate;
  originalRewards = (await db.query("SELECT key, value FROM app_settings WHERE key LIKE 'referral_reward%'")).rows;
  server = createServer((req, res) => {
    thesisAdminHandler(req, res, new URL(req.url, "http://localhost")).catch((err) => {
      console.error(err);
      res.writeHead(500).end();
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  for (const [id, name] of [[MAKER, "thmmaker"], [REFERRED, "thmreferred"], [MEMBER, "thmmember"], [ADMIN, "thmadmin"], [OWNER, "thmowner"]]) {
    await db.query("INSERT INTO rsvps (slack_id, name, sub, name_source, name_rule, name_checked_at) VALUES ($1, $2, '', 'slack', 'display', now())", [id, name]);
  }
});

after(async () => {
  await setRates({ baseRate: originalRate });
  await db.query("DELETE FROM app_settings WHERE key LIKE 'referral_reward%'");
  for (const r of originalRewards) await db.query("INSERT INTO app_settings (key, value) VALUES ($1, $2)", [r.key, r.value]);
  await cleanup();
  await new Promise((resolve) => server.close(resolve));
});

let counter = 0;
const nonce = () => `m${Date.now()}${++counter}${randomBytes(6).toString("hex")}`.padEnd(22, "x");

async function call(method, path, { query = "", body, role = "admin", pii = false, slack, idem, headers = {} } = {}) {
  const payload = body === undefined ? "" : JSON.stringify(body);
  const slackId = slack === undefined ? (role === "superadmin" ? OWNER : ADMIN) : slack;
  const email = role === "superadmin" ? "owner-mods@example.com" : "admin-mods@example.com";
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
      ...headers,
    },
    body: payload || undefined,
  });
  const text = await out.text();
  return { status: out.status, headers: out.headers, text, body: text ? JSON.parse(text) : null, idem: idempotencyKey };
}

const ok = (response, status = 200) => assert.equal(response.status, status, response.text);
const schema = (name, value) => assert.deepEqual(validate(`admin-api-v1#/$defs/${name}`, value), []);
const errorCode = (response, status, code, field) => {
  assert.equal(response.status, status, response.text);
  assert.equal(response.body.error.code, code, response.text);
  if (field) assert.equal(response.body.error.field, field);
  schema("error", response.body);
};
const as = (role) => ({ role });

test("capabilities match the TTY target, additive actions aside", async () => {
  const response = await call("GET", "/capabilities");
  ok(response);
  schema("capabilities", response.body);
  const target = fixture("admin-api/capabilities-tty.json").body;
  assert.deepEqual(response.body.modules.map((m) => m.key).filter((k) => k !== "reconcile" && k !== "submissions"), target.modules.map((m) => m.key));
  const extras = {};
  for (const module of response.body.modules.filter((m) => m.key !== "reconcile" && m.key !== "submissions")) {
    const want = target.modules.find((m) => m.key === module.key);
    assert.deepEqual(module.actions.filter((a) => want.actions.includes(a)), want.actions, module.key);
    assert.deepEqual(module.superadmin, want.superadmin, module.key);
    assert.deepEqual(module.statuses, want.statuses, module.key);
    const added = module.actions.filter((a) => !want.actions.includes(a));
    if (added.length) extras[module.key] = added;
  }
  assert.deepEqual(extras, { shop: ["prices", "image", "categories"], projects: ["hours_holds", "release_hours_hold"] });
});

const READS = ["/overview", "/shop/items", "/shop/categories", "/shop/settings", "/referrals", "/challenges", "/analytics", "/unified", "/team", "/settings", "/mcp_tokens"];

test("reviewers get 403 everywhere, system only reads, admins skip superadmin actions", async () => {
  for (const path of READS) errorCode(await call("GET", path, as("reviewer")), 403, "forbidden");
  for (const [method, path, body] of [["POST", "/shop/items", {}], ["PUT", "/team/UFAKETHM03", { role: "admin" }], ["PATCH", "/settings", {}], ["DELETE", "/mcp_tokens/1"]]) {
    errorCode(await call(method, path, { role: "reviewer", body }), 403, "forbidden");
    errorCode(await call(method, path, { role: "system", slack: "", body }), 403, "forbidden");
  }
  for (const path of ["/overview", "/shop/items", "/referrals", "/challenges", "/unified", "/mcp_tokens", "/settings"]) ok(await call("GET", path, { role: "system", slack: "" }));
  for (const path of ["/shop/settings", "/team"]) errorCode(await call("GET", path, { role: "system", slack: "" }), 403, "forbidden");
  errorCode(await call("GET", "/shop/settings"), 403, "forbidden");
  errorCode(await call("PATCH", "/shop/settings", { body: { earn_rate: "6.00" } }), 403, "forbidden");
  errorCode(await call("GET", "/team"), 403, "forbidden");
  errorCode(await call("PUT", `/team/${MEMBER}`, { body: { role: "reviewer" } }), 403, "forbidden");
  errorCode(await call("DELETE", `/team/${MEMBER}`), 403, "forbidden");
  errorCode(await call("PATCH", "/settings", { body: { referral_reward_active: "1.00" } }), 403, "forbidden");
  errorCode(await call("POST", "/challenges", { body: { title: "Nope", multiplier: 1.2, starts_at: "2027-01-01T00:00:00Z", ends_at: "2027-01-02T00:00:00Z" } }), 403, "forbidden");
  errorCode(await call("PATCH", `/challenges/${CHALLENGE}`, { body: { title: "Nope" } }), 403, "forbidden");
});

test("overview: tiles, queues and attention validate against the schema", async () => {
  await db.query("INSERT INTO orders (slack_id, prize, prize_name, quantity, hours, value_cents, region, status) VALUES ($1, 'ths-mod', 'Thesis mod prize', 1, 3, 300, 'us', 'pending')", [MAKER]);
  for (const range of ["7d", "30d"]) {
    const response = await call("GET", "/overview", { query: `range=${range}` });
    ok(response);
    schema("overview", response.body);
    assert.equal(response.body.range, range);
  }
  const body = (await call("GET", "/overview")).body;
  assert.equal(body.range, "7d");
  assert.ok(body.metrics.some((m) => m.key === "spent" && m.unit === "currency"));
  assert.ok(Number.isInteger(body.queues.orders));
  for (const a of body.attention.filter((x) => x.key === "orders")) assert.equal(a.href, "orders?status=pending");
  errorCode(await call("GET", "/overview", { query: "range=1y" }), 400, "invalid", "range");
  await db.query("DELETE FROM orders WHERE slack_id = $1", [MAKER]);
});

test("shop: create, list, get, update, archive and unarchive", async () => {
  const create = await call("POST", "/shop/items", { body: { slug: SLUG, name: "Thesis mod prize", description: "from tests", image_url: CDN, category: "digital", price: { amount: "12.50", unit: "shells" }, max_per_order: 3, person_limit: 2, physical: false, pinned: false } });
  ok(create);
  schema("shopItem", create.body.item);
  assert.equal(create.body.item.id, SLUG);
  assert.equal(create.body.item.price.amount, "12.50");
  assert.equal(create.body.item.value_cents, 1250);
  assert.equal(create.body.item.max_per_order, 3);
  assert.equal(create.body.item.person_limit, 2);
  assert.deepEqual(create.body.item.regions, []);

  errorCode(await call("POST", "/shop/items", { body: { slug: SLUG, name: "Again", image_url: CDN, category: "digital", price: "1.00" } }), 409, "conflict");
  errorCode(await call("POST", "/shop/items", { body: { name: "No category", image_url: CDN } }), 400, "invalid", "category");
  errorCode(await call("POST", "/shop/items", { body: { name: "Extra", category: "digital", image_url: CDN, price: "1.00", bogus: 1 } }), 400, "invalid", "bogus");
  errorCode(await call("POST", "/shop/items", { body: { name: "Clash", category: "digital", image_url: CDN, price: "1.00", value_cents: 500 } }), 400, "invalid", "price");
  errorCode(await call("POST", "/shop/items", { body: { name: "Bad price", category: "digital", image_url: CDN, price: "1.234" } }), 400, "invalid", "price");

  const list = await call("GET", "/shop/items", { query: `q=thesis mod&category=digital&active=true` });
  ok(list);
  assert.deepEqual(list.body.data.map((i) => i.slug), [SLUG]);
  for (const item of list.body.data) schema("shopItem", item);
  const everything = await call("GET", "/shop/items", { query: "limit=1" });
  assert.equal(everything.body.data.length, 1);
  assert.ok(everything.body.total >= 1);

  const get = await call("GET", `/shop/items/${SLUG}`);
  ok(get);
  schema("shopItem", get.body.item);
  assert.deepEqual(get.body.orders, { pending: 0, units: 0 });
  errorCode(await call("GET", "/shop/items/ths-mod-nothing"), 404, "not_found");
  errorCode(await call("GET", "/shop/items/Bad_Slug"), 404, "not_found");

  const update = await call("PATCH", `/shop/items/${SLUG}`, { body: { name: "Thesis mod prize 2", price: "15.00", pinned: true, sort: 5, person_limit: null } });
  ok(update);
  assert.equal(update.body.item.name, "Thesis mod prize 2");
  assert.equal(update.body.item.price.amount, "15.00");
  assert.equal(update.body.item.pinned, true);
  assert.equal(update.body.item.person_limit, null);
  errorCode(await call("PATCH", `/shop/items/${SLUG}`, { body: { slug: "other" } }), 400, "invalid", "slug");

  const archived = await call("DELETE", `/shop/items/${SLUG}`);
  ok(archived);
  assert.equal(archived.body.item.active, false);
  assert.equal((await call("GET", "/shop/items", { query: "active=false&q=thesis mod" })).body.data.length, 1);
  const restored = await call("PATCH", `/shop/items/${SLUG}`, { body: { active: true } });
  ok(restored);
  assert.equal(restored.body.item.active, true);
  const log = await db.query("SELECT 1 FROM admin_log WHERE action = 'thesis.shop.create' AND target = $1", [`prize:${SLUG}`]);
  assert.equal(log.rowCount, 1);
});

test("shop: a replayed create does not create twice", async () => {
  const body = { slug: SLUG_B, name: "Second", image_url: CDN, category: "digital", price: "4.00" };
  const first = await call("POST", "/shop/items", { body, idem: "idem-shop-create-1" });
  ok(first);
  const again = await call("POST", "/shop/items", { body, idem: "idem-shop-create-1" });
  ok(again);
  assert.equal(again.headers.get("idempotent-replayed"), "true");
  assert.deepEqual(again.body, first.body);
  errorCode(await call("POST", "/shop/items", { body: { ...body, name: "Changed" }, idem: "idem-shop-create-1" }), 409, "idempotency_conflict");
  assert.equal((await db.query("SELECT count(*)::int AS n FROM prizes WHERE slug = $1", [SLUG_B])).rows[0].n, 1);
});

test("shop: regions replace the whole set", async () => {
  const put = await call("PUT", `/shop/items/${SLUG}/regions`, { body: { regions: [{ region: "in", available: true, price: { amount: "19.00", unit: "shells" } }, { region: "other", available: false, price: null }] } });
  ok(put);
  schema("shopItem", put.body.item);
  assert.deepEqual(put.body.item.regions, [{ region: "in", available: true, price: { amount: "19.00", unit: "shells" } }, { region: "other", available: false, price: null }]);
  const next = await call("PUT", `/shop/items/${SLUG}/regions`, { body: { regions: [{ region: "gb", price: "16.00" }] } });
  ok(next);
  assert.deepEqual(next.body.item.regions, [{ region: "gb", available: true, price: { amount: "16.00", unit: "shells" } }]);
  errorCode(await call("PUT", `/shop/items/${SLUG}/regions`, { body: { regions: [{ region: "mars", available: true, price: null }] } }), 400, "invalid", "regions");
  errorCode(await call("PUT", `/shop/items/${SLUG}/regions`, { body: { regions: [{ region: "us" }, { region: "us" }] } }), 400, "invalid", "regions");
  errorCode(await call("PUT", `/shop/items/${SLUG}/regions`, { body: { regions: [{ region: "us", price: "0.00" }] } }), 400, "invalid", "regions");
  errorCode(await call("PUT", `/shop/items/${SLUG}/regions`, { body: { regions: "all" } }), 400, "invalid", "regions");
  errorCode(await call("PUT", `/shop/items/ths-mod-nothing/regions`, { body: { regions: [] } }), 404, "not_found");
});

test("shop: bulk prices with dry run, then for real", async () => {
  const changes = [{ item_id: SLUG, region: null, price: "20.00" }, { item_id: SLUG, region: "in", price: { amount: "25.00", unit: "shells" } }, { item_id: SLUG_B, region: "gb", price: "5.00" }, { item_id: SLUG, region: "gb", price: null }];
  const dry = await call("POST", "/shop/prices/bulk", { body: { changes, dry_run: true } });
  ok(dry);
  assert.deepEqual(dry.body.changes[0], { item_id: SLUG, region: null, before: { amount: "15.00", unit: "shells" }, after: { amount: "20.00", unit: "shells" } });
  assert.equal(dry.body.changes.length, 4);
  assert.equal((await call("GET", `/shop/items/${SLUG}`)).body.item.price.amount, "15.00");
  const real = await call("POST", "/shop/prices/bulk", { body: { changes, dry_run: false } });
  ok(real);
  assert.deepEqual(real.body.changes, dry.body.changes);
  const item = (await call("GET", `/shop/items/${SLUG}`)).body.item;
  assert.equal(item.price.amount, "20.00");
  assert.deepEqual(item.regions, [{ region: "in", available: true, price: { amount: "25.00", unit: "shells" } }]);
  const second = (await call("GET", `/shop/items/${SLUG_B}`)).body.item;
  assert.deepEqual(second.regions, [{ region: "gb", available: true, price: { amount: "5.00", unit: "shells" } }]);
  errorCode(await call("POST", "/shop/prices/bulk", { body: { changes: [{ item_id: "ths-mod-nothing", region: null, price: "1.00" }] } }), 404, "not_found");
  errorCode(await call("POST", "/shop/prices/bulk", { body: { changes: [{ item_id: SLUG, region: null, price: null }] } }), 400, "invalid", "changes");
  errorCode(await call("POST", "/shop/prices/bulk", { body: { changes: [{ item_id: SLUG, region: "mars", price: "1.00" }] } }), 400, "invalid", "changes");
  errorCode(await call("POST", "/shop/prices/bulk", { body: { changes: [{ item_id: SLUG, region: "in", price: "1.00" }, { item_id: SLUG, region: "in", price: "2.00" }] } }), 400, "invalid", "changes");
  errorCode(await call("POST", "/shop/prices/bulk", { body: { changes: [] } }), 400, "invalid", "changes");
  errorCode(await call("POST", "/shop/prices/bulk", { body: { changes: [{ item_id: SLUG, price: "1.00", extra: 1 }] } }), 400, "invalid", "changes");
});

test("shop: reorder needs every item once and categories group items", async () => {
  const before = (await call("GET", "/shop/items", { query: "limit=200" })).body.data.map((i) => i.id);
  const flipped = [...before.slice(1), before[0]];
  const reorder = await call("POST", "/shop/items/reorder", { body: { ids: flipped } });
  ok(reorder);
  assert.deepEqual([...reorder.body.items].sort((a, b) => a.sort - b.sort).map((i) => i.id), flipped);
  errorCode(await call("POST", "/shop/items/reorder", { body: { ids: before.slice(1) } }), 400, "invalid");
  ok(await call("POST", "/shop/items/reorder", { body: { ids: before } }));
  const categories = await call("GET", "/shop/categories");
  ok(categories);
  const digital = categories.body.data.find((c) => c.key === "digital");
  assert.ok(digital.items >= 2);
  assert.equal(digital.label, "Digital");
});

test("shop: image from a CDN link, uploads need the CDN key", async () => {
  const set = await call("POST", `/shop/items/${SLUG}/image`, { body: { url: "https://cdn.hackclub.com/ths-mod-new.png" } });
  ok(set);
  assert.equal(set.body.item.image_url, "https://cdn.hackclub.com/ths-mod-new.png");
  schema("shopItem", set.body.item);
  const upload = await call("POST", `/shop/items/${SLUG}/image`, { body: { data: Buffer.from("\x89PNG\r\n\x1a\n").toString("base64"), filename: "a.png" } });
  assert.ok([400, 422].includes(upload.status), upload.text);
  errorCode(await call("POST", `/shop/items/${SLUG}/image`, { body: {} }), 400, "invalid");
  errorCode(await call("POST", `/shop/items/${SLUG}/image`, { body: { url: CDN, data: "AAAA" } }), 400, "invalid");
  errorCode(await call("POST", "/shop/items/ths-mod-nothing/image", { body: { url: CDN } }), 404, "not_found");
});

test("shop settings: the earn rate is superadmin only", async () => {
  const get = await call("GET", "/shop/settings", as("superadmin"));
  ok(get);
  assert.equal(get.body.earn_rate.unit, "shells");
  assert.equal(get.body.earn_rate.amount, originalRate.toFixed(2));
  const patch = await call("PATCH", "/shop/settings", { role: "superadmin", body: { earn_rate: { amount: "6.50", unit: "shells" } } });
  ok(patch);
  assert.equal(patch.body.earn_rate.amount, "6.50");
  assert.equal((await getRates()).baseRate, 6.5);
  errorCode(await call("PATCH", "/shop/settings", { role: "superadmin", body: { earn_rate: "99.00" } }), 400, "invalid");
  errorCode(await call("PATCH", "/shop/settings", { role: "superadmin", body: {} }), 400, "invalid", "earn_rate");
  await setRates({ baseRate: originalRate });
});

test("referrals: list with totals, flags filter and referrer detail", async () => {
  await db.query("INSERT INTO referral_codes (code, slack_id) VALUES ('thsmodcode', $1)", [MAKER]);
  await db.query("INSERT INTO referrals (referred_slack_id, referrer_slack_id) VALUES ($1, $2)", [REFERRED, MAKER]);
  const list = await call("GET", "/referrals", { query: `q=${MAKER}` });
  ok(list);
  assert.equal(list.body.data.length, 1);
  const row = list.body.data[0];
  assert.equal(row.referrer.id, MAKER);
  assert.equal(row.code, "thsmodcode");
  assert.equal(row.referred, 1);
  assert.equal(row.earned.unit, "shells");
  assert.deepEqual(row.flags, []);
  assert.equal(typeof list.body.totals.referred, "number");
  assert.deepEqual((await call("GET", "/referrals", { query: `q=${MAKER}&flagged=1` })).body.data, []);
  const detail = await call("GET", `/referrals/${MAKER}`);
  ok(detail);
  assert.equal(detail.body.referrer.code, "thsmodcode");
  assert.equal(detail.body.referred[0].id, REFERRED);
  assert.equal(detail.body.referred[0].active, false);
  errorCode(await call("GET", "/referrals/UFAKETHMNONE"), 404, "not_found");
  errorCode(await call("GET", "/referrals/not-a-slack-id"), 404, "not_found");
  errorCode(await call("GET", "/referrals", { query: "flagged=maybe" }), 400, "invalid", "flagged");
});

test("challenges: list, create and update are superadmin where reserved", async () => {
  const create = await call("POST", "/challenges", { role: "superadmin", body: { slug: CHALLENGE, title: "Thesis mod challenge", description: "tests", shells_per_hour: 7.5, starts_at: "2027-01-01T00:00:00Z", ends_at: "2027-02-01T00:00:00Z" } });
  ok(create);
  assert.equal(create.body.challenge.slug, CHALLENGE);
  assert.equal(create.body.challenge.running, false);
  assert.equal(create.body.challenge.multiplier, Math.round((7.5 / originalRate) * 100) / 100);
  errorCode(await call("POST", "/challenges", { role: "superadmin", body: { slug: CHALLENGE, title: "Twice", multiplier: 1.5, starts_at: "2027-01-01T00:00:00Z", ends_at: "2027-02-01T00:00:00Z" } }), 409, "conflict");
  errorCode(await call("POST", "/challenges", { role: "superadmin", body: { title: "Both", multiplier: 1.5, shells_per_hour: 7, starts_at: "2027-01-01T00:00:00Z", ends_at: "2027-02-01T00:00:00Z" } }), 400, "invalid", "multiplier");
  errorCode(await call("POST", "/challenges", { role: "superadmin", body: { title: "Backwards", multiplier: 1.5, starts_at: "2027-02-01T00:00:00Z", ends_at: "2027-01-01T00:00:00Z" } }), 400, "invalid");
  errorCode(await call("POST", "/challenges", { role: "superadmin", body: { title: "No dates", multiplier: 1.5 } }), 400, "invalid", "starts_at");
  const update = await call("PATCH", `/challenges/${CHALLENGE}`, { role: "superadmin", body: { title: "Renamed", multiplier: 1.4, active: false } });
  ok(update);
  assert.equal(update.body.challenge.title, "Renamed");
  assert.equal(update.body.challenge.multiplier, 1.4);
  assert.equal(update.body.challenge.active, false);
  errorCode(await call("PATCH", "/challenges/ths-mod-nothing", { role: "superadmin", body: { title: "x" } }), 404, "not_found");
  const list = await call("GET", "/challenges");
  ok(list);
  const found = list.body.data.find((c) => c.slug === CHALLENGE);
  assert.deepEqual(Object.keys(found).slice(0, 10), ["slug", "title", "description", "multiplier", "starts_at", "ends_at", "active", "running", "entries", "shipped"]);
  assert.equal(found.entries, 0);
});

test("analytics: series and tables for every range", async () => {
  for (const range of ["7d", "30d", "all"]) {
    const response = await call("GET", "/analytics", { query: `range=${range}` });
    ok(response);
    assert.equal(response.body.range, range);
    for (const s of response.body.series) {
      assert.ok(s.key && s.label && s.unit);
      for (const p of s.points) assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(p.day) && Number.isFinite(p.value));
    }
    const keys = response.body.tables.map((t) => t.key);
    for (const key of ["funnel", "prizes", "liability", "signups_recent", "traffic_pages", "traffic_funnel"]) assert.ok(keys.includes(key), key);
    for (const t of response.body.tables) for (const row of t.rows) assert.deepEqual(Object.keys(row).sort(), t.columns.map((c) => c.key).sort(), t.key);
    assert.ok(response.body.series.some((s) => s.key === "signups"));
  }
  errorCode(await call("GET", "/analytics", { query: "range=1y" }), 400, "invalid", "range");
});

test("unified: list with status filter and retry", async () => {
  const project = await appStore.createProject(MAKER, { name: "thmunified", description: "d", codeUrl: "https://github.com/tty-tests/thmunified", demoUrl: "https://example.com", hackatimeProjects: [], usedAi: false, aiUsage: "", screenshotUrl: "https://tty.hackclub.com/prizes/aseprite.jpg" });
  await db.query("INSERT INTO unified_pushes (project_id, status, attempts, last_error) VALUES ($1, 'failed', 5, 'airtable said no')", [project.id]);
  const list = await call("GET", "/unified", { query: "status=failed" });
  ok(list);
  const row = list.body.data.find((p) => p.project_id === String(project.id));
  assert.equal(row.project_title, "thmunified");
  assert.equal(row.status, "failed");
  assert.equal(row.last_error, "airtable said no");
  assert.equal("payload" in row, false);
  assert.deepEqual((await call("GET", "/unified", { query: "status=sent" })).body.data.filter((p) => p.project_id === String(project.id)), []);
  errorCode(await call("GET", "/unified", { query: "status=wat" }), 400, "invalid", "status");
  const retry = await call("POST", `/unified/${project.id}/retry`, { body: {} });
  ok(retry);
  assert.equal(retry.body.push.status, "pending");
  assert.equal(retry.body.push.attempts, 0);
  errorCode(await call("POST", "/unified/987654321/retry", { body: {} }), 404, "not_found");
  errorCode(await call("POST", "/unified/abc/retry", { body: {} }), 404, "not_found");
});

test("team: superadmin lists, changes and removes roles", async () => {
  const put = await call("PUT", `/team/${MEMBER}`, { role: "superadmin", body: { role: "reviewer" } });
  ok(put);
  const member = put.body.members.find((m) => m.id === MEMBER);
  assert.equal(member.role, "reviewer");
  assert.equal(member.owner, false);
  assert.deepEqual(put.body.roles, ["reviewer", "admin"]);
  const list = await call("GET", "/team", as("superadmin"));
  ok(list);
  assert.ok(list.body.members.some((m) => m.id === MEMBER));
  const promote = await call("PUT", `/team/${MEMBER}`, { role: "superadmin", body: { role: "admin" } });
  assert.equal(promote.body.members.find((m) => m.id === MEMBER).role, "admin");
  errorCode(await call("PUT", `/team/${MEMBER}`, { role: "superadmin", body: { role: "owner" } }), 400, "invalid", "role");
  errorCode(await call("PUT", "/team/not-a-slack-id", { role: "superadmin", body: { role: "admin" } }), 404, "not_found");
  errorCode(await call("PUT", `/team/${OWNER}`, { role: "superadmin", body: { role: "reviewer" } }), 409, "conflict");
  const removed = await call("DELETE", `/team/${MEMBER}`, as("superadmin"));
  ok(removed);
  assert.equal(removed.body.members.some((m) => m.id === MEMBER), false);
  errorCode(await call("DELETE", `/team/${MEMBER}`, as("superadmin")), 404, "not_found");
  const log = await db.query("SELECT 1 FROM admin_log WHERE action = 'team.add' AND user_slack_id = $1", [MEMBER]);
  assert.equal(log.rowCount, 1);
});

test("settings: referral rewards are readable by admins and changed by superadmins", async () => {
  const get = await call("GET", "/settings");
  ok(get);
  assert.deepEqual(get.body.settings.map((s) => s.key), ["referral_reward_active", "referral_reward_passive"]);
  for (const s of get.body.settings) assert.deepEqual([s.type, s.superadmin, s.min, s.max], ["decimal", true, "0.00", "100.00"]);
  const patch = await call("PATCH", "/settings", { role: "superadmin", body: { referral_reward_active: "2.50", referral_reward_passive: 0.5 } });
  ok(patch);
  assert.deepEqual(patch.body.settings.map((s) => s.value), ["2.50", "0.50"]);
  assert.deepEqual((await call("GET", "/settings")).body.settings.map((s) => s.value), ["2.50", "0.50"]);
  errorCode(await call("PATCH", "/settings", { role: "superadmin", body: { referral_reward_active: "101.00" } }), 400, "invalid");
  errorCode(await call("PATCH", "/settings", { role: "superadmin", body: {} }), 400, "invalid");
  errorCode(await call("PATCH", "/settings", { role: "superadmin", body: { earn_rate: "5.00" } }), 400, "invalid", "earn_rate");
});

test("mcp tokens: list without values and revoke", async () => {
  const { record } = await createPersonalToken(MAKER, { name: "thesis mod token", scopes: ["tty:read"], days: 1 });
  const list = await call("GET", "/mcp_tokens", { query: "limit=200" });
  ok(list);
  const row = list.body.data.find((t) => t.id === record.id);
  assert.equal(row.name, "thesis mod token");
  assert.equal(row.owner.id, MAKER);
  assert.equal(row.active, true);
  assert.deepEqual(row.scopes, ["tty:read"]);
  assert.match(row.display, /^tty_pat_.{0,2}\.\.\..{4}$/);
  assert.equal("token" in row || "token_hash" in row, false);
  const revoke = await call("DELETE", `/mcp_tokens/${record.id}`);
  ok(revoke);
  assert.equal(revoke.body.token.id, record.id);
  assert.ok(revoke.body.token.revoked_at);
  assert.equal((await call("GET", "/mcp_tokens", { query: "limit=200" })).body.data.find((t) => t.id === record.id).active, false);
  errorCode(await call("DELETE", "/mcp_tokens/987654321"), 404, "not_found");
  errorCode(await call("DELETE", "/mcp_tokens/abc"), 404, "not_found");
});

import "./_db-guard.mjs";
import { ensureSchema } from "./_schema.mjs";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";

for (const file of [".env.local", ".env"]) if (existsSync(file)) process.loadEnvFile(file);
for (const key of ["SLACK_BOT_TOKEN", "SLACK_APP_TOKEN", "HACKATIME_CLIENT_ID", "HACKATIME_CLIENT_SECRET", "UNIFIED_AIRTABLE_API_KEY", "HACKCLUB_CDN_API_KEY"]) delete process.env[key];
process.env.SLACK_SYNC = "off";
process.env.UNIFIED_SYNC = "off";
delete process.env.NODE_ENV;

const { appStore } = await import("../server/app-store.mjs");
const { adminStore } = await import("../server/admin-store.mjs");
const { listPrizes } = await import("../server/prize-store.mjs");
const { identityStore } = await import("../server/identity-store.mjs");
const ordersModule = await import(process.env.GRANT_ORDERS_MODULE ?? "../server/thesis/modules/orders.mjs");

const exportGrants = ordersModule.default.find((route) => route.action === "grants_export").handler;
const SLUG = "grt-card";
const PREFIX = "UFAKEGRT";
let db;
let counter = 0;

const actorFor = () => ({ slackId: `${PREFIX}A${++counter}`, name: "Thesis", role: "admin", thesisSuperadmin: true, emailHash: "grtactor" });
const run = (actor, body) => {
  const ctx = { actor, pii: true, body, audit: null };
  return exportGrants(ctx).then((result) => ({ result, ctx }));
};

async function cleanup() {
  await db.query("DELETE FROM orders WHERE slack_id LIKE $1", [`${PREFIX}%`]);
  await db.query("DELETE FROM prizes WHERE slug = $1", [SLUG]);
  await db.query("DELETE FROM admin_log WHERE actor_slack_id LIKE $1 OR user_slack_id LIKE $1", [`${PREFIX}%`]);
  await db.query("DELETE FROM identities WHERE slack_id LIKE $1", [`${PREFIX}%`]);
  await db.query("DELETE FROM bans WHERE slack_id LIKE $1", [`${PREFIX}%`]);
  await db.query("DROP TRIGGER IF EXISTS grt_fail ON orders");
  await db.query("DROP FUNCTION IF EXISTS grt_fail()");
}

async function makers(count, tag) {
  const ids = [];
  for (let i = 0; i < count; i++) {
    const id = `${PREFIX}${tag}${String(i).padStart(3, "0")}`;
    await identityStore.save(id, { firstName: "Mak", lastName: "Er", email: `${id.toLowerCase()}@example.com`, verificationStatus: "verified", yswsEligible: true });
    ids.push(id);
  }
  return ids;
}

const orderRoute = (action) => ordersModule.default.find((route) => route.action === action).handler;

const place = async (slackId) =>
  String((await db.query("INSERT INTO orders (slack_id, prize, prize_name, quantity, hours, value_cents, status) VALUES ($1, $2, '$10 Card', 1, 10, 1000, 'pending') RETURNING id", [slackId, SLUG])).rows[0].id);

const statuses = async (ids) => new Map((await db.query("SELECT id, status, dm_status FROM orders WHERE id = ANY($1::bigint[])", [ids])).rows.map((r) => [String(r.id), r]));
const csvRows = (csv) => csv.split("\r\n").slice(1).filter(Boolean);

await ensureSchema();

before(async () => {
  db = await adminStore.db();
  await Promise.all([listPrizes({ includeInactive: true }), appStore.db(), identityStore.db()]);
  await cleanup();
  await db.query("INSERT INTO prizes (slug, name, description, category, value_cents, physical) VALUES ($1, '$10 Card', '', 'Digital', 1000, false)", [SLUG]);
});

after(async () => {
  await cleanup();
});

test("a failure on order 26 of 40 leaves all 40 pending and sends no DMs", async () => {
  const people = await makers(8, "F");
  const ids = [];
  for (let i = 0; i < 40; i++) ids.push(await place(people[i % people.length]));
  await db.query(`CREATE FUNCTION grt_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.status = 'fulfilled' AND NEW.id = ${ids[25]} THEN RAISE EXCEPTION 'injected'; END IF; RETURN NEW; END $$`);
  await db.query("CREATE TRIGGER grt_fail BEFORE UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION grt_fail()");
  try {
    await assert.rejects(run(actorFor(), { mark_fulfilled: true, ids }));
  } finally {
    await db.query("DROP TRIGGER grt_fail ON orders");
    await db.query("DROP FUNCTION grt_fail()");
  }
  const after = await statuses(ids);
  assert.equal([...after.values()].filter((r) => r.status === "pending").length, 40);
  assert.equal([...after.values()].filter((r) => r.dm_status !== null).length, 0);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM admin_log WHERE action = 'order.fulfil' AND target = ANY($1::text[])", [ids.map((id) => `order:${id}`)])).rows[0].n, 0);
  const retry = await run(actorFor(), { mark_fulfilled: true, ids });
  assert.equal(retry.result.orders.length, 40);
});

test("80 makers export without exhausting the personal data budget", async () => {
  const people = await makers(80, "B");
  const ids = [];
  for (const slackId of people) ids.push(await place(slackId));
  const actor = actorFor();
  const first = await run(actor, { mark_fulfilled: false, ids });
  assert.equal(first.result.orders.length, 80);
  assert.equal(csvRows(first.result.csv).length, 80);
  const second = await run(actor, { mark_fulfilled: false, ids });
  assert.equal(second.result.orders.length, 80);
  const reads = (await db.query("SELECT user_slack_id, details FROM admin_log WHERE action = 'identity.read' AND actor_slack_id = $1", [actor.slackId])).rows;
  assert.equal(reads.length, 160);
  assert.equal(reads[0].details.orders, 80);
  assert.deepEqual(new Set(reads.map((read) => read.user_slack_id)), new Set(people));
});

test("an order fulfilled by someone else meanwhile is skipped with its reason and left out of the csv", async () => {
  const people = await makers(3, "R");
  const ids = [];
  for (const slackId of people) ids.push(await place(slackId));
  const original = adminStore.fulfilOrders.bind(adminStore);
  const originalDecide = adminStore.decideOrder.bind(adminStore);
  const flip = () => db.query("UPDATE orders SET status = 'fulfilled' WHERE id = $1", [ids[1]]);
  adminStore.fulfilOrders = async (...args) => {
    await flip();
    return original(...args);
  };
  adminStore.decideOrder = async (actor, id, ...rest) => {
    if (id === ids[1]) await flip();
    return originalDecide(actor, id, ...rest);
  };
  let outcome;
  try {
    outcome = await run(actorFor(), { mark_fulfilled: true, ids });
  } finally {
    adminStore.fulfilOrders = original;
    adminStore.decideOrder = originalDecide;
  }
  assert.deepEqual(outcome.result.orders, [ids[0], ids[2]]);
  assert.equal(csvRows(outcome.result.csv).length, 2);
  assert.doesNotMatch(outcome.result.csv, new RegExp(people[1].toLowerCase()));
  assert.deepEqual(outcome.ctx.audit.details.skipped, [{ id: ids[1], reason: "not pending (fulfilled)" }]);
  const after = await statuses(ids);
  assert.equal(after.get(ids[1]).dm_status, null);
});

test("csv rows are exactly the fulfilled set, with a real reason for every skipped id", async () => {
  const people = await makers(4, "C");
  const ids = [];
  for (const slackId of people) ids.push(await place(slackId));
  const actor = actorFor();
  const ownOrder = await place(actor.slackId);
  await db.query("INSERT INTO bans (slack_id, reason, banned_by) VALUES ($1, 'test', 'x')", [people[3]]);
  const { result, ctx } = await run(actor, { mark_fulfilled: true, ids: [...ids, ownOrder, "999999999999"] });
  const after = await statuses([...ids, ownOrder]);
  const fulfilled = ids.filter((id) => after.get(id).status === "fulfilled");
  assert.deepEqual(result.orders.slice().sort(), fulfilled.slice().sort());
  assert.equal(csvRows(result.csv).length, fulfilled.length);
  assert.equal(after.get(ownOrder).status, "pending");
  const reasons = Object.fromEntries(ctx.audit.details.skipped.map((s) => [s.id, s.reason]));
  assert.equal(reasons[ownOrder], "your own order");
  assert.equal(reasons["999999999999"], "no such order");
  const logged = (await db.query("SELECT target FROM admin_log WHERE action = 'order.fulfil' AND target = ANY($1::text[])", [ids.map((id) => `order:${id}`)])).rows.map((r) => r.target.slice(6));
  assert.deepEqual(logged.sort(), fulfilled.slice().sort());
});

test("a rejected export spends no personal data budget", async () => {
  const people = await makers(1, "V");
  const id = await place(people[0]);
  await db.query("UPDATE orders SET value_cents = 0 WHERE id = $1", [id]);
  const actor = actorFor();
  await assert.rejects(run(actor, { mark_fulfilled: false, ids: [id] }));
  assert.equal((await db.query("SELECT count(*)::int AS n FROM admin_log WHERE action = 'identity.read' AND actor_slack_id = $1", [actor.slackId])).rows[0].n, 0);
});

test("a dollar prize is granted at its real value, not its marked up shell price", async () => {
  const people = await makers(2, "D");
  await db.query("UPDATE prizes SET value_cents = 600, per_kind = 'dollar', per_dollars = 5 WHERE slug = $1", [SLUG]);
  try {
    const order = async (slackId, quantity) =>
      String((await db.query("INSERT INTO orders (slack_id, prize, prize_name, quantity, hours, value_cents, status) VALUES ($1, $2, 'Steam gift card', $3, $4, $5, 'pending') RETURNING id", [slackId, SLUG, quantity, quantity * 6, quantity * 600])).rows[0].id);
    const ids = [await order(people[0], 1), await order(people[0], 2), await order(people[1], 18)];
    const { result } = await run(actorFor(), { mark_fulfilled: false, ids });
    assert.deepEqual(csvRows(result.csv).map((row) => Number(row.split(",")[1])), [1500, 9000]);
    const shown = await orderRoute("get")({ actor: actorFor(), params: { id: ids[2] }, query: {}, body: {}, page: { limit: 50, offset: 0 } });
    assert.equal(shown.order.value_cents, 9000);
    assert.equal(shown.order.cost.amount, "108.00");
    const listed = await orderRoute("list")({ actor: actorFor(), params: {}, query: { status: "pending", q: people[0] }, body: {}, page: { limit: 50, offset: 0 } });
    assert.equal(listed.data.find((o) => o.id === ids[0]).value_cents, 500);
  } finally {
    await db.query("UPDATE prizes SET value_cents = 1000, per_kind = 'none', per_dollars = NULL WHERE slug = $1", [SLUG]);
  }
});

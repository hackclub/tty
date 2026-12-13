import "./_db-guard.mjs";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";

for (const key of ["SLACK_BOT_TOKEN", "SLACK_APP_TOKEN", "HACKATIME_CLIENT_ID", "HACKATIME_CLIENT_SECRET", "UNIFIED_AIRTABLE_API_KEY"]) delete process.env[key];
process.env.SLACK_SYNC = "off";
delete process.env.NODE_ENV;

const OWNER = { slackId: "UFAKEORDOWN", name: "Order Owner", role: "admin" };
const REVIEWER = { slackId: "UFAKEORDADM", name: "Order Admin", role: "admin" };
const MAKER = "UFAKEORDMKA";
const RACER = "UFAKEORDMKB";
const REFUNDER = "UFAKEORDMKC";
process.env.ADMIN_SLACK_IDS = [process.env.ADMIN_SLACK_IDS, OWNER.slackId].filter(Boolean).join(",");

const CHEAP = "ufakeord-cheap";
const PRICEY = "ufakeord-pricey";
const LIMITED = "ufakeord-limited";
const SLUGS = [CHEAP, PRICEY, LIMITED];

const { appRoutes } = await import("../server/app-api.mjs");
const { appStore } = await import("../server/app-store.mjs");
const { adminStore } = await import("../server/admin-store.mjs");
const { createPrize } = await import("../server/admin-prizes.mjs");
const { identityStore, regionChangeProblem, REGION_LOCK_MS } = await import("../server/identity-store.mjs");
const { signSession } = await import("../src/lib/session-token.mjs");
const { cookieName } = await import("../server/http.mjs");

let db;
let server;
let origin;

async function cleanup() {
  await db.query("DELETE FROM shell_adjustments WHERE slack_id LIKE 'UFAKEORD%' OR created_by LIKE 'UFAKEORD%'");
  await db.query("DELETE FROM orders WHERE slack_id LIKE 'UFAKEORD%'");
  await db.query("DELETE FROM identities WHERE slack_id LIKE 'UFAKEORD%'");
  await db.query("DELETE FROM projects WHERE slack_id LIKE 'UFAKEORD%'");
  await db.query("DELETE FROM prizes WHERE slug = ANY($1)", [SLUGS]);
  await db.query("DELETE FROM admin_log WHERE actor_slack_id LIKE 'UFAKEORD%'");
}

const cookies = new Map();

const call = async (slackId, path, method = "GET", body) => {
  const res = await fetch(`${origin}${path}`, {
    method,
    headers: { origin, "content-type": "application/json", cookie: `${cookieName("session")}=${cookies.get(slackId)}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};

const order = (slackId, prize, extra = {}) => call(slackId, "/api/orders", "POST", { prize, ...extra });
const available = async (slackId) => (await appStore.balance(slackId)).available;
const spent = async (slackId) => (await appStore.balance(slackId)).spent;
const grant = (slackId, amount) => adminStore.adjustShells(OWNER, slackId, { amount, reason: "order test funds" });

async function makeMaker(slackId) {
  await appStore.createProject(slackId, { name: `ord-${slackId}`, description: "a terminal app", codeUrl: "https://github.com/tty-tests/orders", demoUrl: "https://example.com/app", hackatimeProjects: [], usedAi: false, aiUsage: "", screenshotUrl: "https://tty.hackclub.com/prizes/aseprite.jpg" });
  await identityStore.save(slackId, {
    firstName: "Order",
    lastName: "Tester",
    email: "order@example.com",
    birthday: "2008-01-01",
    addressLine1: "1 Test Street",
    city: "Testville",
    state: "CA",
    postalCode: "90001",
    country: "US",
    verificationStatus: "verified",
    yswsEligible: true,
  });
  cookies.set(slackId, signSession({ slackId, name: slackId }));
}

before(async () => {
  db = await adminStore.db();
  await cleanup();
  await createPrize(OWNER, { slug: CHEAP, name: "Cheap prize", category: "digital", valueCents: 500, maxQuantity: 5, imageUrl: "/prizes/kagi.jpg" });
  await createPrize(OWNER, { slug: PRICEY, name: "Pricey prize", category: "digital", valueCents: 100000, maxQuantity: 1, imageUrl: "/prizes/kagi.jpg" });
  await createPrize(OWNER, { slug: LIMITED, name: "Limited prize", category: "digital", valueCents: 100, maxQuantity: 3, personLimit: 2, imageUrl: "/prizes/kagi.jpg" });
  for (const slackId of [MAKER, RACER, REFUNDER]) await makeMaker(slackId);
  server = createServer((req, res) => {
    const route = appRoutes[new URL(req.url, "http://localhost").pathname];
    if (!route) return void res.writeHead(404).end();
    void route(req, res, new URL(req.url, "http://localhost"));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await cleanup();
  server?.close();
  await db.end?.().catch(() => {});
});

test("an order spends shells at the prize's price and shows up in the balance", async () => {
  await grant(MAKER, 20);
  assert.equal(await available(MAKER), 20);
  const res = await order(MAKER, CHEAP, { quantity: 2, quoted: 10 });
  assert.equal(res.status, 200);
  assert.equal(res.body.order.shells, 10);
  assert.equal(res.body.order.status, "pending");
  assert.equal(res.body.balance.available, 10);
  assert.equal(res.body.balance.spent, 10);
  assert.equal(await available(MAKER), 10);
  assert.equal(await spent(MAKER), 10);
});

test("a price the page showed that is lower than the real price is refused with 409", async () => {
  const before = await available(MAKER);
  const res = await order(MAKER, CHEAP, { quantity: 1, quoted: 4.99 });
  assert.equal(res.status, 409);
  assert.match(res.body.error, /price changed/);
  assert.equal(await available(MAKER), before);
  const bad = await order(MAKER, CHEAP, { quantity: 1, quoted: "free" });
  assert.equal(bad.status, 409);
  assert.equal(await available(MAKER), before);
  const same = await order(MAKER, CHEAP, { quantity: 1, quoted: 5 });
  assert.equal(same.status, 200);
  assert.equal(await available(MAKER), before - 5);
});

test("an order that costs more than the balance is refused with 402 and nothing is stored", async () => {
  const before = await available(MAKER);
  const count = (await db.query("SELECT count(*)::int AS n FROM orders WHERE slack_id = $1", [MAKER])).rows[0].n;
  const res = await order(MAKER, PRICEY);
  assert.equal(res.status, 402);
  assert.equal(await available(MAKER), before);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM orders WHERE slack_id = $1", [MAKER])).rows[0].n, count);
});

test("the per-person limit counts pending and fulfilled units and refuses the rest with 409", async () => {
  await grant(MAKER, 10);
  const start = await available(MAKER);
  assert.equal((await order(MAKER, LIMITED, { quantity: 2 })).status, 200);
  assert.equal(await available(MAKER), start - 2);
  const over = await order(MAKER, LIMITED, { quantity: 1 });
  assert.equal(over.status, 409);
  assert.match(over.body.error, /limit/);
  assert.equal(await available(MAKER), start - 2);
  const tooMany = await order(MAKER, LIMITED, { quantity: 3 });
  assert.equal(tooMany.status, 409);
  assert.equal(await available(MAKER), start - 2);
});

test("orders are refused for 30 days after the address region changed, and open again after", async () => {
  await grant(MAKER, 10);
  const start = await available(MAKER);
  await db.query("UPDATE identities SET region_changed_at = now() WHERE slack_id = $1", [MAKER]);
  const locked = await order(MAKER, CHEAP);
  assert.equal(locked.status, 409);
  assert.match(locked.body.error, /address region changed recently, orders open again on/);
  assert.equal(await available(MAKER), start);
  assert.match(await regionChangeProblem(MAKER), /orders open again on/);

  await db.query("UPDATE identities SET region_changed_at = now() - $2::bigint * interval '1 millisecond' - interval '1 minute' WHERE slack_id = $1", [MAKER, REGION_LOCK_MS]);
  assert.equal(await regionChangeProblem(MAKER), null);
  assert.equal((await order(MAKER, CHEAP)).status, 200);
  assert.equal(await available(MAKER), start - 5);
});

test("two simultaneous orders on a balance that covers one: exactly one succeeds", async () => {
  await grant(RACER, 5);
  assert.equal(await available(RACER), 5);
  const results = await Promise.all([order(RACER, CHEAP), order(RACER, CHEAP)]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 402]);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM orders WHERE slack_id = $1", [RACER])).rows[0].n, 1);
  assert.equal(await available(RACER), 0);
  assert.equal(await spent(RACER), 5);
});

test("rejecting or cancelling an order refunds it, fulfilling keeps the spend, reopening charges again", async () => {
  await grant(REFUNDER, 30);
  const ids = [];
  for (let i = 0; i < 3; i++) {
    const res = await order(REFUNDER, CHEAP);
    assert.equal(res.status, 200);
    ids.push(res.body.order.id);
  }
  assert.equal(await available(REFUNDER), 15);
  assert.equal(await spent(REFUNDER), 15);
  const [toReject, toCancel, toFulfil] = ids;

  const rejected = await adminStore.decideOrder(REVIEWER, toReject, "reject", { note: "out of stock" });
  assert.equal(rejected.order.status, "rejected");
  assert.equal(rejected.balance.available, 20);
  assert.equal(await spent(REFUNDER), 10);

  const cancelled = await adminStore.decideOrder(REVIEWER, toCancel, "cancel");
  assert.equal(cancelled.order.status, "cancelled");
  assert.equal(await available(REFUNDER), 25);
  assert.equal(await spent(REFUNDER), 5);

  const fulfilled = await adminStore.decideOrder(REVIEWER, toFulfil, "fulfil");
  assert.equal(fulfilled.order.status, "fulfilled");
  assert.equal(await available(REFUNDER), 25);
  assert.equal(await spent(REFUNDER), 5);

  const reopened = await adminStore.decideOrder(REVIEWER, toReject, "reopen");
  assert.equal(reopened.order.status, "pending");
  assert.equal(await available(REFUNDER), 20);
  assert.equal(await spent(REFUNDER), 10);

  const rejectedFulfilled = await adminStore.decideOrder(REVIEWER, toFulfil, "reject", { note: "lost in the mail" });
  assert.equal(rejectedFulfilled.order.status, "rejected");
  assert.equal(await available(REFUNDER), 25);
  assert.equal(await spent(REFUNDER), 5);
});

test("reopening needs the balance, and a reject needs a reason, and nobody decides their own order", async () => {
  const drained = await db.query("SELECT id FROM orders WHERE slack_id = $1 AND status = 'rejected' ORDER BY id LIMIT 1", [REFUNDER]);
  const id = String(drained.rows[0].id);
  await adminStore.adjustShells(OWNER, REFUNDER, { amount: -(await available(REFUNDER)), reason: "drain for reopen" });
  assert.equal(await available(REFUNDER), 0);
  await assert.rejects(() => adminStore.decideOrder(REVIEWER, id, "reopen"), (err) => err.status === 409);
  assert.equal(await available(REFUNDER), 0);

  const pending = (await db.query("SELECT id FROM orders WHERE slack_id = $1 AND status = 'pending' LIMIT 1", [REFUNDER])).rows[0].id;
  await assert.rejects(() => adminStore.decideOrder(REVIEWER, String(pending), "reject"), (err) => err.status === 400);
  await assert.rejects(() => adminStore.decideOrder({ ...REVIEWER, slackId: REFUNDER }, String(pending), "fulfil"), (err) => err.status === 409);
  assert.equal(await spent(REFUNDER), 5);
});

test("a maker cancelling a pending order refunds it through the API", async () => {
  await grant(RACER, 5);
  const placed = await order(RACER, CHEAP);
  assert.equal(placed.status, 200);
  assert.equal(await available(RACER), 0);
  const cancelled = await call(RACER, `/api/orders/cancel?id=${placed.body.order.id}`, "POST");
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.body.order.status, "cancelled");
  assert.equal(cancelled.body.balance.available, 5);
  assert.equal(await available(RACER), 5);
  const again = await call(RACER, `/api/orders/cancel?id=${placed.body.order.id}`, "POST");
  assert.equal(again.status, 409);
  assert.equal(await available(RACER), 5);
});

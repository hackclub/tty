import "./_db-guard.mjs";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync } from "node:fs";

for (const file of [".env.local", ".env"]) if (existsSync(file)) process.loadEnvFile(file);
for (const key of ["SLACK_BOT_TOKEN", "SLACK_APP_TOKEN", "HACKATIME_CLIENT_ID", "HACKATIME_CLIENT_SECRET", "UNIFIED_AIRTABLE_API_KEY"]) delete process.env[key];
process.env.SLACK_SYNC = "off";
process.env.DEV_USER = "UFAKEFIXCA:Fix A";
delete process.env.NODE_ENV;

const { appRoutes } = await import("../server/app-api.mjs");
const { appStore } = await import("../server/app-store.mjs");
const { galleryPage, galleryRoutes } = await import("../server/gallery.mjs");
const { repoHost, repoKey } = await import("../server/repo-host.mjs");
const { normaliseRepoUrl, evidenceFlags } = await import("../server/review-evidence.mjs");
const { normalizeRepoUrl, buildUnifiedFields, UNIFIED_FIELDS } = await import("../server/unified.mjs");
const { sealFulfilment } = await import("../server/sealed.mjs");

const { createPrize } = await import("../server/admin-prizes.mjs");

const PRIZE_ADMIN = { slackId: "UFAKEFIXCP", name: "Fix Admin", role: "admin" };
const MAKER = "UFAKEFIXCA";
const OTHER = "UFAKEFIXCB";
const routes = { ...appRoutes, ...galleryRoutes };

let db;
let server;
let origin;

async function cleanup() {
  await db.query("DELETE FROM shell_adjustments WHERE slack_id LIKE 'UFAKEFIXC%'");
  await db.query("DELETE FROM orders WHERE slack_id LIKE 'UFAKEFIXC%'");
  await db.query("DELETE FROM projects WHERE slack_id LIKE 'UFAKEFIXC%'");
}

before(async () => {
  db = await appStore.db();
  await cleanup();
  repoHost.fetch = async () => {
    throw new Error("offline");
  };
  server = createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    const route = routes[url.pathname];
    if (!route) return void res.writeHead(404).end();
    void route(req, res, url);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await cleanup();
  server.close();
  await db.end?.().catch(() => {});
});

const call = async (path, method = "GET", body) => {
  const res = await fetch(`${origin}${path}`, { method, headers: { origin, "content-type": "application/json" }, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => null) };
};

const makeProject = (slackId, name) =>
  appStore.createProject(slackId, { name, description: "a terminal app", codeUrl: "https://github.com/fix-tests/app", demoUrl: "https://fix-tests.example.com", hackatimeProjects: [], usedAi: false, aiUsage: "", screenshotUrl: "https://shots.example.com/app.png" });

test("ship refuses non-canonical and unknown ids before any check is skipped", async () => {
  const own = await makeProject(MAKER, "fixc-ship");
  const other = await makeProject(OTHER, "fixc-other");
  for (const id of [`0${own.id}`, `00${own.id}`, "0"]) {
    const res = await call(`/api/projects/status?id=${id}`, "POST", { status: "submitted" });
    assert.equal(res.status, 400, id);
  }
  for (const id of [other.id, "999999999999999"]) {
    const res = await call(`/api/projects/status?id=${id}`, "POST", { status: "submitted" });
    assert.equal(res.status, 404, id);
    assert.equal(res.body.error, "that project doesn't exist");
  }
  const { rows } = await db.query("SELECT id, status FROM projects WHERE id = ANY($1::bigint[])", [[own.id, other.id]]);
  assert.deepEqual(rows.map((r) => r.status), ["building", "building"]);
  assert.equal((await call(`/api/orders/cancel?id=0${own.id}`, "POST")).status, 400);
});

test("a pending order with a fulfilment note can't be cancelled and its note stays hidden", async () => {
  await db.query("INSERT INTO shell_adjustments (slack_id, amount, reason, kind, created_by) VALUES ($1, 50, 'fix test grant', 'manual', $1)", [MAKER]);
  const placed = await appStore.placeOrder(MAKER, { prize: "fixc-prize", prizeName: "Fix prize", quantity: 1, shells: 10, rate: 1, valueCents: 1000, region: "us" });
  assert.ok(!("valueCents" in placed.order));
  assert.ok(!("rate" in placed.order));
  const id = placed.order.id;
  await db.query("UPDATE orders SET fulfilment_sealed = $2 WHERE id = $1", [id, sealFulfilment(id, MAKER, "FAKE-GIFT-CODE")]);

  const shop = await call("/api/shop");
  assert.equal(shop.status, 200);
  const listed = shop.body.orders.find((o) => o.id === id);
  assert.equal(listed.fulfilmentNote, "");
  assert.ok(!("valueCents" in listed) && !("rate" in listed));

  const cancel = await call(`/api/orders/cancel?id=${id}`, "POST");
  assert.equal(cancel.status, 409);
  assert.equal(cancel.body.error, "this order is being fulfilled, ask in #tty");
  assert.equal((await db.query("SELECT status FROM orders WHERE id = $1", [id])).rows[0].status, "pending");

  await db.query("UPDATE orders SET status = 'fulfilled' WHERE id = $1", [id]);
  const fulfilled = (await call("/api/shop")).body.orders.find((o) => o.id === id);
  assert.equal(fulfilled.fulfilmentNote, "FAKE-GIFT-CODE");
  assert.equal((await call(`/api/orders/cancel?id=${id}`, "POST")).body.error, "only pending orders can be cancelled");

  const plain = await appStore.placeOrder(MAKER, { prize: "fixc-prize", prizeName: "Fix prize", quantity: 1, shells: 5, rate: 1, valueCents: 500, region: "us" });
  const cancelled = await call(`/api/orders/cancel?id=${plain.order.id}`, "POST");
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.body.order.status, "cancelled");
  assert.ok(!("valueCents" in cancelled.body.order));
});

test("order quantity must be a JSON integer", async () => {
  const slug = "ufakefixc-qty";
  await createPrize(PRIZE_ADMIN, { slug, name: slug, category: "digital", valueCents: 500, imageUrl: "/prizes/kagi.jpg" });
  try {
    for (const quantity of ["1", true, [1], 1.5, null]) {
      const res = await call("/api/orders", "POST", { prize: slug, quantity });
      assert.equal(res.status, 400, JSON.stringify(quantity));
    }
    assert.equal((await db.query("SELECT count(*)::int AS n FROM orders WHERE slack_id = $1 AND prize = $2", [MAKER, slug])).rows[0].n, 0);
  } finally {
    await db.query("DELETE FROM prizes WHERE slug = $1", [slug]);
    await db.query("DELETE FROM admin_log WHERE actor_slack_id = $1", [PRIZE_ADMIN.slackId]).catch(() => {});
  }
});

test("an oversized JSON body gets a 413 answer", async () => {
  for (const size of [20 * 1024, 2 * 1024 * 1024]) {
    const res = await call("/api/projects", "POST", JSON.stringify({ name: "x".repeat(size) }));
    assert.equal(res.status, 413);
    assert.equal(res.body.error, "request body too large");
  }
});

test("a maker can hide and show an approved project in the gallery at once", async () => {
  const project = await makeProject(MAKER, "fixc-gallery");
  const other = await makeProject(OTHER, "fixc-gallery-other");
  await db.query("UPDATE projects SET status = 'approved', reviewed_at = now() + interval '1 hour' WHERE id = ANY($1::bigint[])", [[project.id, other.id]]);
  const ids = async () => (await galleryPage(1)).projects.map((p) => p.id);
  assert.ok((await ids()).includes(project.id));

  const hidden = await call(`/api/projects/gallery?id=${project.id}`, "POST", { show: false });
  assert.equal(hidden.status, 200);
  assert.equal(hidden.body.project.showInGallery, false);
  assert.equal(hidden.body.project.status, "approved");
  assert.ok(!(await ids()).includes(project.id));
  assert.equal((await call(`/api/gallery/image?id=${project.id}`)).status, 404);
  assert.equal((await call(`/api/gallery/image?id=0${project.id}`)).status, 400);

  assert.equal((await call(`/api/projects/gallery?id=${project.id}`, "POST", { show: "no" })).status, 400);
  assert.equal((await call(`/api/projects/gallery?id=0${project.id}`, "POST", { show: true })).status, 400);
  assert.equal((await call(`/api/projects/gallery?id=${other.id}`, "POST", { show: false })).status, 404);
  assert.equal((await db.query("SELECT show_in_gallery FROM projects WHERE id = $1", [other.id])).rows[0].show_in_gallery, true);

  const shown = await call(`/api/projects/gallery?id=${project.id}`, "POST", { show: true });
  assert.equal(shown.body.project.showInGallery, true);
  assert.ok((await ids()).includes(project.id));
});

test("duplicate checks compare one canonical repository key", () => {
  const same = [
    "https://github.com/alice/tool",
    "https://github.com/Alice/Tool/tree/main",
    "https://www.github.com/alice//tool/",
    "http://github.com/alice/tool.git",
    "https://github.com/alice/tool/issues?x=1#top",
    "https://github.com/alice/tool/blob/main/README.md",
  ];
  for (const url of same) {
    assert.equal(repoKey(url), "github:alice/tool", url);
    assert.equal(normaliseRepoUrl(url), "github:alice/tool", url);
    assert.equal(normalizeRepoUrl(url), "github:alice/tool", url);
  }
  assert.equal(repoKey("https://gitlab.com/G/Sub/Proj/-/tree/main"), repoKey("https://gitlab.com/g/sub/proj"));
  assert.notEqual(repoKey("https://github.com/alice/tool2"), repoKey("https://github.com/alice/tool"));
  assert.notEqual(repoKey("https://codeberg.org/alice/tool"), repoKey("https://github.com/alice/tool"));
  assert.equal(repoKey("https://example.com/a/b/"), "example.com/a/b");
  assert.equal(normalizeRepoUrl(null), "");

  const project = { codeUrl: "https://github.com/alice/tool", demoUrl: "https://github.com/alice/tool/releases/tag/v1", hackatimeProjects: [], user: { slackId: MAKER } };
  const evidence = { repo: { status: "ok", commitCount: 20, readme: { status: "ok" }, release: { assets: [{ name: "tool.tar.gz" }] } } };
  assert.ok(!evidenceFlags(project, evidence).some((f) => f.code === "DEMO_IS_REPO"));
  assert.ok(evidenceFlags({ ...project, demoUrl: project.codeUrl }, evidence).some((f) => f.code === "DEMO_IS_REPO"));
});

test("a malformed percent escape in the screenshot name doesn't break the Unified fields", () => {
  const birthday = new Date(Date.now() - 15 * 365.25 * 86_400_000).toISOString().slice(0, 10);
  const build = (screenshot) =>
    buildUnifiedFields({
      project: { id: 1, name: "tool", code_url: "https://github.com/alice/tool", demo_url: "https://alice.example.org", screenshot_url: screenshot, description: "a terminal app", hackatime_projects: ["tool"] },
      review: { approvedHours: 5, trackedHours: 5, technicalNotes: "a custom renderer", hackatimeUserId: "42", previousHours: null, reviewedAt: new Date() },
      identity: { firstName: "A", lastName: "B", email: "a@example.org", birthday, addressLine1: "1 Main St", city: "X", state: "Y", postalCode: "1", country: "US", updatedAt: new Date().toISOString(), verificationStatus: "verified", yswsEligible: true },
      hackatimeRanges: "tool 1/1/2026-1/2/2026",
      recordKey: "a".repeat(32),
    });
  const broken = build("https://shots.example.org/app%E0%A4%A.png");
  assert.deepEqual(broken.errors, []);
  assert.equal(broken.fields[UNIFIED_FIELDS.screenshot][0].filename, "screenshot.png");
  assert.equal(build("https://shots.example.org/my%20app.png").fields[UNIFIED_FIELDS.screenshot][0].filename, "my app.png");
});

test("rounding approved hours down for Unified is not a deflation, a real cut still needs a reason", () => {
  const birthday = new Date(Date.now() - 15 * 365.25 * 86_400_000).toISOString().slice(0, 10);
  const build = (approvedHours, trackedHours, deflationReason = "") =>
    buildUnifiedFields({
      project: { id: 1, name: "tool", code_url: "https://github.com/alice/tool", demo_url: "https://alice.example.org", screenshot_url: "https://shots.example.org/app.png", description: "a terminal app", hackatime_projects: ["tool"] },
      review: { approvedHours, trackedHours, deflationReason, technicalNotes: "a custom renderer", hackatimeUserId: "42", previousHours: null, reviewedAt: new Date() },
      identity: { firstName: "A", lastName: "B", email: "a@example.org", birthday, addressLine1: "1 Main St", city: "X", state: "Y", postalCode: "1", country: "US", updatedAt: new Date().toISOString(), verificationStatus: "verified", yswsEligible: true },
      hackatimeRanges: "tool 1/1/2026-1/2/2026",
      recordKey: "a".repeat(32),
    });
  for (const hours of [10.15, 10.19]) {
    const rounded = build(hours, hours);
    assert.deepEqual(rounded.errors, []);
    assert.equal(rounded.fields[UNIFIED_FIELDS.hours], 10.1);
    assert.equal(rounded.fields[UNIFIED_FIELDS.deflation], undefined);
  }
  assert.deepEqual(build(3.71, 4.44).errors, ["hours were deflated from 4.44 to 3.7 without a deflation reason"]);
  assert.equal(build(3.71, 4.44, "cut 43m").fields[UNIFIED_FIELDS.deflation], "Deflated from 4.44 hours to 3.7 hours. cut 43m.");
});

test("schema init rewrites referral reward reasons without names, and only rows that differ", async () => {
  const passive = "referral reward: someone signed up through your link";
  const active = "referral reward: someone you referred got a project approved";
  const insert = async (ref, reason) =>
    (await db.query("INSERT INTO shell_adjustments (slack_id, amount, reason, kind, created_by, ref) VALUES ($1, 1, $3, 'referral_reward', 'system', $2) RETURNING id", [MAKER, ref, reason])).rows[0].id;
  const passiveId = await insert("referral-passive:UFAKEFIXCB", "referral reward: Jane Doe signed up through your link with a verified Hack Club identity");
  const activeId = await insert("UFAKEFIXCB", "referral reward: Jane Doe reached 2 approved hours");
  const cleanId = await insert("referral-passive:UFAKEFIXCC", passive);
  const manualId = (await db.query("INSERT INTO shell_adjustments (slack_id, amount, reason, kind, created_by) VALUES ($1, 1, 'thanks Jane Doe', 'manual', 'system') RETURNING id", [MAKER])).rows[0].id;
  const before = (await db.query("SELECT xmin::text AS x FROM shell_adjustments WHERE id = $1", [cleanId])).rows[0].x;

  appStore.ready = null;
  await appStore.db();

  const { rows } = await db.query("SELECT id, reason, xmin::text AS x FROM shell_adjustments WHERE id = ANY($1::bigint[])", [[passiveId, activeId, cleanId, manualId]]);
  const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
  assert.equal(byId[passiveId].reason, passive);
  assert.equal(byId[activeId].reason, active);
  assert.equal(byId[cleanId].reason, passive);
  assert.equal(byId[cleanId].x, before);
  assert.equal(byId[manualId].reason, "thanks Jane Doe");
});

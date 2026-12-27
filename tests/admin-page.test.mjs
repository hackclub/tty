import "./_db-guard.mjs";
import { ensureSchema } from "./_schema.mjs";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";

delete process.env.DEV_USER;
delete process.env.NODE_ENV;
delete process.env.THESIS_ADMIN_URL;

const OWNER = "UFAKEADMOW";
const ADMIN = "UFAKEADMAD";
const REVIEWER = "UFAKEADMRV";
const NOBODY = "UFAKEADMNO";
process.env.ADMIN_SLACK_IDS = OWNER;

const { adminPage, adminRoutes, isAdminPage } = await import("../server/admin-api.mjs");
const { signSession } = await import("../src/lib/session-token.mjs");
const { refreshRevokedSessions } = await import("../server/revoked-sessions.mjs");
const { STATS_EXPORTS, STATS_SECTIONS } = await import("../server/admin-stats.mjs");
const { adminStore } = await import("../server/admin-store.mjs");

await ensureSchema();

let db;
let server;
let base;

const cookie = (slackId) => `tty_session=${signSession({ sub: `test:${slackId}`, slackId, name: "admin test" })}`;
const as = (slackId, extra = {}) => ({ cookie: cookie(slackId), "x-forwarded-for": "203.0.113.20", ...extra });
const write = (slackId) => as(slackId, { origin: base, "content-type": "application/json" });
const request = (path, init = {}) => fetch(`${base}${path}`, { redirect: "manual", ...init });

async function cleanup() {
  await db.query("DELETE FROM roles WHERE slack_id = ANY($1)", [[ADMIN, REVIEWER]]);
  await db.query("DELETE FROM challenges WHERE slug = 'admin-test-challenge'");
}

before(async () => {
  db = await adminStore.db();
  await refreshRevokedSessions();
  await cleanup();
  await db.query("INSERT INTO roles (slack_id, role, granted_by) VALUES ($1, 'admin', $3), ($2, 'reviewer', $3)", [ADMIN, REVIEWER, OWNER]);
  server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
    if (isAdminPage(url.pathname)) {
      return void adminPage(req, res, (_req, _res, pathname) => {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end(`page ${pathname}`);
      });
    }
    const route = adminRoutes[url.pathname];
    if (!route) {
      res.writeHead(404);
      return void res.end();
    }
    Promise.resolve(route(req, res, url)).catch((err) => {
      res.writeHead(500);
      res.end(String(err?.message ?? err));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await cleanup();
  await new Promise((resolve) => server.close(resolve));
  await db.end?.();
});

const READ_PATHS = [
  "/api/admin/referrals",
  "/api/admin/challenges",
  ...STATS_SECTIONS.map((section) => `/api/admin/analytics?section=${section}`),
  "/api/admin/referrers",
  `/api/admin/referrers?id=${OWNER}`,
  ...[...STATS_EXPORTS, "referrers"].map((table) => `/api/admin/export?table=${table}`),
];

test("every admin route refuses a visitor with no session", async () => {
  for (const path of READ_PATHS) {
    const res = await request(path, { headers: { "x-forwarded-for": "203.0.113.20" } });
    assert.equal(res.status, 401, path);
  }
});

test("a signed-in person without a role and a reviewer get 404 from every admin route", async () => {
  for (const slackId of [NOBODY, REVIEWER]) {
    for (const path of READ_PATHS) {
      const res = await request(path, { headers: as(slackId) });
      assert.equal(res.status, 404, `${slackId} ${path}`);
    }
    const post = await request("/api/admin/referrals", { method: "POST", headers: write(slackId), body: JSON.stringify({ active: 1, passive: 1 }) });
    assert.equal(post.status, 404);
  }
});

test("an admin reads referrals, challenges and analytics", async () => {
  const referrals = await (await request("/api/admin/referrals", { headers: as(ADMIN) })).json();
  assert.equal(typeof referrals.settings.active, "number");
  assert.ok(referrals.overview.totals);
  const challenges = await request("/api/admin/challenges", { headers: as(ADMIN) });
  assert.equal(challenges.status, 200);
  assert.ok(Array.isArray((await challenges.json()).challenges));
  for (const section of STATS_SECTIONS) {
    const res = await request(`/api/admin/analytics?section=${section}&range=7d`, { headers: as(ADMIN) });
    assert.equal(res.status, 200, section);
    assert.equal((await res.json()).period.range, "7d");
  }
  for (const section of ["", "nope", "constructor"]) assert.equal((await request(`/api/admin/analytics?section=${section}`, { headers: as(ADMIN) })).status, 400);
});

test("an admin lists referrers and downloads tables, and bad input is refused", async () => {
  const list = await (await request("/api/admin/referrers?flagged=1&q=%25", { headers: as(ADMIN) })).json();
  assert.ok(Array.isArray(list.leaders));
  for (const query of ["offset=-1", "offset=1e99", "offset=x", "id=", "id=<b>"]) assert.equal((await request(`/api/admin/referrers?${query}`, { headers: as(ADMIN) })).status, 400, query);
  const csv = await request("/api/admin/export?table=sources&range=7d", { headers: as(ADMIN) });
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get("content-type"), /^text\/csv/);
  assert.equal(csv.headers.get("content-disposition"), 'attachment; filename="tty-sources.csv"');
  const bad = await request(`/api/admin/export?table=${encodeURIComponent('x"\r\nset-cookie: a=b')}`, { headers: as(ADMIN) });
  assert.equal(bad.status, 400);
  assert.equal((await request("/api/admin/analytics?section=overview", { method: "POST", headers: write(ADMIN), body: "{}" })).status, 405);
});

test("writes need a same-origin request, and an admin who is not an owner is refused", async () => {
  const noOrigin = await request("/api/admin/referrals", { method: "POST", headers: as(OWNER, { "content-type": "application/json" }), body: JSON.stringify({ active: 1, passive: 1 }) });
  assert.equal(noOrigin.status, 403);
  const reward = await request("/api/admin/referrals", { method: "POST", headers: write(ADMIN), body: JSON.stringify({ active: 1, passive: 1 }) });
  assert.equal(reward.status, 403);
  const challenge = await request("/api/admin/challenges", {
    method: "POST",
    headers: write(ADMIN),
    body: JSON.stringify({ title: "Admin test challenge", slug: "admin-test-challenge", shellsPerHour: 6, startsAt: "2030-01-01T00:00:00Z", endsAt: "2030-02-01T00:00:00Z" }),
  });
  assert.equal(challenge.status, 403);
  const rows = await db.query("SELECT 1 FROM challenges WHERE slug = 'admin-test-challenge'");
  assert.equal(rows.rowCount, 0);
});

test("an owner creates and updates a challenge and saves referral rewards", async () => {
  const before = await (await request("/api/admin/referrals", { headers: as(OWNER) })).json();
  try {
    const created = await request("/api/admin/challenges", {
      method: "POST",
      headers: write(OWNER),
      body: JSON.stringify({ title: "Admin test challenge", slug: "admin-test-challenge", shellsPerHour: 6, startsAt: "2030-01-01T00:00:00Z", endsAt: "2030-02-01T00:00:00Z" }),
    });
    assert.equal(created.status, 200);
    const updated = await request("/api/admin/challenges?slug=admin-test-challenge", { method: "PUT", headers: write(OWNER), body: JSON.stringify({ active: false }) });
    assert.equal(updated.status, 200);
    assert.equal((await updated.json()).challenge.active, false);
    const badSlug = await request("/api/admin/challenges?slug=Not%20A%20Slug", { method: "PUT", headers: write(OWNER), body: "{}" });
    assert.equal(badSlug.status, 400);
    const saved = await request("/api/admin/referrals", { method: "POST", headers: write(OWNER), body: JSON.stringify({ active: 2, passive: 1 }) });
    assert.equal(saved.status, 200);
    assert.deepEqual([(await saved.json()).settings.active], [2]);
  } finally {
    await request("/api/admin/referrals", { method: "POST", headers: write(OWNER), body: JSON.stringify({ active: before.settings.active, passive: before.settings.passive }) });
  }
});

test("the admin page is served to admins only", async () => {
  const anonymous = await request("/admin", { headers: { "x-forwarded-for": "203.0.113.20" } });
  assert.equal(anonymous.status, 302);
  assert.equal(anonymous.headers.get("location"), "/api/auth/login?next=/admin");
  for (const slackId of [NOBODY, REVIEWER]) assert.equal((await request("/admin", { headers: as(slackId) })).status, 404);
  const admin = await request("/admin", { headers: as(ADMIN) });
  assert.equal(admin.status, 200);
  assert.equal(await admin.text(), "page /admin/index.html");
  assert.equal((await request("/admin", { method: "POST", headers: write(ADMIN), body: "{}" })).status, 405);
});

test("only the admin page itself is an admin page", () => {
  assert.equal(isAdminPage("/admin"), true);
  assert.equal(isAdminPage("/admin/"), true);
  assert.equal(isAdminPage("/%61dmin"), true);
  assert.equal(isAdminPage("/admin/users"), false);
  assert.equal(isAdminPage("/admin/index.html.br"), true);
});

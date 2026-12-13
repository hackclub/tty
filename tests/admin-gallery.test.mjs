import "./_db-guard.mjs";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";

for (const file of [".env.local", ".env"]) if (existsSync(file)) process.loadEnvFile(file);
for (const key of ["SLACK_BOT_TOKEN", "SLACK_APP_TOKEN", "HACKATIME_CLIENT_ID", "HACKATIME_CLIENT_SECRET", "UNIFIED_AIRTABLE_API_KEY"]) delete process.env[key];
process.env.SLACK_SYNC = "off";
delete process.env.NODE_ENV;

const { appStore } = await import("../server/app-store.mjs");
const { adminStore } = await import("../server/admin-store.mjs");
const { setBannedLocally } = await import("../server/bans.mjs");
const { forgetGalleryProject, galleryPage } = await import("../server/gallery.mjs");

const ADMIN = { slackId: "UFAKEFIXHGA", name: "Test Admin", role: "admin" };
const MAKERS = ["UFAKEFIXHG1", "UFAKEFIXHG2", "UFAKEFIXHG3", "UFAKEFIXHG4"];

let db;

async function cleanup() {
  await db.query("DELETE FROM project_reviews WHERE reviewer_slack_id LIKE 'UFAKEFIXHG%'");
  await db.query("DELETE FROM admin_log WHERE actor_slack_id LIKE 'UFAKEFIXHG%' OR user_slack_id LIKE 'UFAKEFIXHG%'");
  await db.query("DELETE FROM bans WHERE slack_id LIKE 'UFAKEFIXHG%' OR banned_by LIKE 'UFAKEFIXHG%'");
  await db.query("DELETE FROM shell_adjustments WHERE slack_id LIKE 'UFAKEFIXHG%'");
  await db.query("DELETE FROM orders WHERE slack_id LIKE 'UFAKEFIXHG%'");
  await db.query("DELETE FROM projects WHERE slack_id LIKE 'UFAKEFIXHG%'");
}

before(async () => {
  db = await adminStore.db();
  await cleanup();
});

after(async () => {
  for (const slackId of MAKERS) setBannedLocally(slackId, false);
  await cleanup();
});

const fields = (name) => ({
  name,
  description: "a terminal app with a renderer",
  codeUrl: `https://github.com/tty-tests/${name}`,
  demoUrl: "https://example.com/app",
  hackatimeProjects: [],
  usedAi: false,
  aiUsage: "",
  screenshotUrl: "https://tty.hackclub.com/prizes/aseprite.jpg",
  showInGallery: true,
});

async function approvedProject(slackId, name) {
  const project = await appStore.createProject(slackId, fields(name));
  await db.query(
    "UPDATE projects SET status = 'approved', approved_hours = 2, approved_shells = 10, shell_rate = 5, reviewed_at = now() + interval '1 day' WHERE id = $1",
    [project.id],
  );
  forgetGalleryProject(project.id);
  return project.id;
}

const shown = async (id) => (await galleryPage(1)).projects.some((p) => p.id === String(id));
const decide = (id, body) => adminStore.decide(ADMIN, id, body, { appUrl: "http://localhost" });

test("reverting an approval drops the project from the cached gallery at once", async () => {
  const id = await approvedProject(MAKERS[0], "tstfixh-revert");
  assert.equal(await shown(id), true);
  await decide(id, { stage: "approved", decision: "reverted", internalNote: "approved by mistake" });
  assert.equal(await shown(id), false);
});

test("banning a maker drops their projects from the cached gallery at once", async () => {
  const id = await approvedProject(MAKERS[1], "tstfixh-ban");
  assert.equal(await shown(id), true);
  await adminStore.banUser(ADMIN, MAKERS[1], "test ban, gallery cache");
  assert.equal(await shown(id), false);
});

test("rejecting an update shows the restored project in the gallery at once", async () => {
  const id = await approvedProject(MAKERS[2], "tstfixh-update");
  await appStore.shipUpdate(MAKERS[2], id, "added a settings screen", {});
  assert.equal(await shown(id), false);
  await decide(id, { stage: "t1", decision: "rejected", noteToMaker: "not an update of this project", checklist: {} });
  assert.equal((await db.query("SELECT status FROM projects WHERE id = $1", [id])).rows[0].status, "approved");
  assert.equal(await shown(id), true);
});

test("a fulfilment note can only come with the fulfil action", async () => {
  const insert = async (status) =>
    (await db.query("INSERT INTO orders (slack_id, prize, prize_name, quantity, hours, status) VALUES ($1, 'tstfixh', 'Test prize', 1, 5, $2) RETURNING id", [MAKERS[3], status])).rows[0].id;
  const pending = await insert("pending");
  for (const action of ["reject", "cancel"]) {
    await assert.rejects(adminStore.decideOrder(ADMIN, pending, action, { note: "out of stock", fulfilmentNote: "GIFT-CODE-0000" }), /only a fulfilled order/);
  }
  const cancelled = await insert("cancelled");
  await assert.rejects(adminStore.decideOrder(ADMIN, cancelled, "reopen", { fulfilmentNote: "GIFT-CODE-0000" }), /only a fulfilled order/);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM orders WHERE slack_id = $1 AND fulfilment_sealed IS NOT NULL", [MAKERS[3]])).rows[0].n, 0);
  const cleared = await adminStore.decideOrder(ADMIN, pending, "cancel", { fulfilmentNote: "" });
  assert.equal(cleared.order.status, "cancelled");
  const fulfilled = await adminStore.decideOrder(ADMIN, await insert("pending"), "fulfil", { fulfilmentNote: "GIFT-CODE-0000" });
  assert.equal(fulfilled.order.status, "fulfilled");
  assert.equal(fulfilled.order.fulfilmentNote, "GIFT-CODE-0000");
});

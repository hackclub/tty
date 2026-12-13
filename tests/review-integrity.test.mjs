import "./_db-guard.mjs";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";

for (const file of [".env.local", ".env"]) if (existsSync(file)) process.loadEnvFile(file);
for (const key of ["SLACK_BOT_TOKEN", "SLACK_APP_TOKEN", "HACKATIME_CLIENT_ID", "HACKATIME_CLIENT_SECRET", "UNIFIED_AIRTABLE_API_KEY"]) delete process.env[key];
process.env.SLACK_SYNC = "off";
process.env.DEV_USER = "UFAKEFXXTM:Fix Maker";
process.env.ADMIN_SLACK_IDS = "UFAKEFXXTO";
process.env.HACKATIME_URL = "http://127.0.0.1:9";
delete process.env.NODE_ENV;

const realEvidence = new URL("../server/review-evidence.mjs", import.meta.url).href;
const stub = `export * from ${JSON.stringify(realEvidence)};
import * as real from ${JSON.stringify(realEvidence)};
export function cachedEvidence(project) { return globalThis.__ttyEvidenceStub ? globalThis.__ttyEvidenceStub.cached(project) : real.cachedEvidence(project); }
export async function evidenceFor(project, options) { return globalThis.__ttyEvidenceStub ? globalThis.__ttyEvidenceStub.fetch(project) : real.evidenceFor(project, options); }`;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "./review-evidence.mjs" && context.parentURL?.endsWith("/server/admin-store.mjs")) return { url: `data:text/javascript,${encodeURIComponent(stub)}`, shortCircuit: true };
    return next(specifier, context);
  },
});

const { appRoutes } = await import("../server/app-api.mjs");
const { appStore } = await import("../server/app-store.mjs");
const { IDENTITY_BLOCKED, adminStore, pushForViewer } = await import("../server/admin-store.mjs");
const { REVIEW_SCHEMA } = await import("../server/review-schema.mjs");
const { IDENTITY_FIELDS } = await import("../server/unified.mjs");
const { hackatimeStore } = await import("../server/hackatime-store.mjs");
const { repoHost } = await import("../server/repo-host.mjs");
const { reviewTools } = await import("../server/mcp/tools/review.mjs");
const { rsvpStore } = await import("../server/rsvp-store.mjs");

const MAKER = "UFAKEFXXTM";
const OTHER = "UFAKEFXXTN";
const REVIEWER = { slackId: "UFAKEFXXTR", name: "Test Reviewer", role: "reviewer" };
const ADMIN = { slackId: "UFAKEFXXTA", name: "Test Admin", role: "admin" };
const OWNER = { slackId: "UFAKEFXXTO", name: "Test Owner", role: "admin" };

let db;
let server;
let origin;

async function cleanup() {
  await db.query("DELETE FROM project_reviews WHERE reviewer_slack_id LIKE 'UFAKEFXXT%'");
  await db.query("DELETE FROM admin_log WHERE actor_slack_id LIKE 'UFAKEFXXT%' OR user_slack_id LIKE 'UFAKEFXXT%'");
  await db.query("DELETE FROM shell_adjustments WHERE slack_id LIKE 'UFAKEFXXT%'");
  await db.query("DELETE FROM hackatime_tokens WHERE slack_id LIKE 'UFAKEFXXT%'");
  await db.query("DELETE FROM projects WHERE slack_id LIKE 'UFAKEFXXT%'");
}

before(async () => {
  db = await adminStore.db();
  await rsvpStore.db();
  await hackatimeStore.db();
  await cleanup();
  globalThis.__ttyEvidenceStub = {
    cached: () => null,
    fetch: () => ({ fetchedAt: new Date().toISOString(), hackatime: { status: "unavailable", since: null, totalSeconds: 0, challengeSeconds: null, hackatimeUserId: null, projects: [], error: "Couldn't reach Hackatime." } }),
  };
  repoHost.fetch = async () => {
    throw new Error("offline");
  };
  server = createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    const route = appRoutes[url.pathname];
    if (!route) return void res.writeHead(404).end();
    void route(req, res, url);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  delete globalThis.__ttyEvidenceStub;
  await cleanup();
  server.close();
});

const fields = (name, extra = {}) => ({
  name,
  description: "a terminal app with a renderer",
  codeUrl: "https://github.com/fxx-tests/integrity",
  demoUrl: "https://example.com/app",
  hackatimeProjects: ["fxxt-app"],
  usedAi: false,
  aiUsage: "",
  screenshotUrl: "https://tty.hackclub.com/prizes/aseprite.jpg",
  ...extra,
});
const checklist = Object.fromEntries(Array.from({ length: 16 }, (_, i) => [i + 1, true]));
const t2 = (hours) => ({
  stage: "t2",
  decision: "approved",
  trackedHours: hours,
  approvedHours: hours,
  hackatimeRanges: "app 1/1/2026-1/2/2026",
  technicalNotes: "A custom renderer with keyboard navigation, config loading and saved state.",
  justification: "Matches the commit history.",
  noteToMaker: "nice",
  duplicateJustification: "test projects share a repo",
});
const decide = (actor, id, body) => adminStore.decide(actor, id, body, { appUrl: "http://localhost" });
const row = async (id) => (await db.query("SELECT * FROM projects WHERE id = $1", [id])).rows[0];
const logOf = async (id) => (await db.query("SELECT details FROM admin_log WHERE target = $1 AND action = 'review.t2.approved'", [`project:${id}`])).rows[0]?.details;
const call = async (path, method = "GET", body) => {
  const res = await fetch(`${origin}${path}`, { method, headers: { origin, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => null) };
};

async function inT2(name, ship = {}, extra = {}) {
  const project = await appStore.createProject(MAKER, fields(name, extra));
  await appStore.setProjectStatus(MAKER, project.id, "submitted", { shellRate: 5, ...ship });
  await decide(REVIEWER, project.id, { stage: "t1", decision: "approved", checklist });
  return project;
}

async function approved(name, extra = {}) {
  const project = await appStore.createProject(MAKER, fields(name, extra));
  await db.query("UPDATE projects SET status = 'approved', approved_hours = 5, approved_shells = 25, shell_rate = 5, tracked_baseline = 5, reviewed_at = now() - interval '3 days' WHERE id = $1", [project.id]);
  return project;
}

test("without a Hackatime answer only owners approve hours Hackatime never confirmed", async () => {
  const unknown = await inT2("fxxt-unknown");
  for (const actor of [REVIEWER, ADMIN]) {
    for (const hours of [1000, 3]) await assert.rejects(decide(actor, unknown.id, t2(hours)), /Hackatime can't confirm the hours for this project, so an owner has to approve it/);
  }
  const mcp = reviewTools.find((tool) => tool.name === "decide_t2_review");
  await assert.rejects(mcp.run(REVIEWER, { id: unknown.id, ...t2(999) }, { appUrl: "http://localhost" }), /an owner has to approve it/);
  assert.equal((await row(unknown.id)).status, "submitted");

  const owned = await decide(OWNER, unknown.id, t2(1000));
  assert.equal(owned.project.approvedShells, 5000);
  assert.equal((await logOf(unknown.id)).hoursUncapped, true);

  const shipped = await inT2("fxxt-shipped", { claimedHours: 4.5 });
  await assert.rejects(decide(REVIEWER, shipped.id, t2(1000)), /can't be more than the 4.5h it showed when this shipped/);
  await assert.rejects(mcp.run(REVIEWER, { id: shipped.id, ...t2(999) }, { appUrl: "http://localhost" }), /4.5h it showed when this shipped/);
  const done = await decide(REVIEWER, shipped.id, t2(4.5));
  assert.equal(done.project.approvedShells, 22.5);
  const log = await logOf(shipped.id);
  assert.equal(log.hoursCappedAtShip, 4.5);
  assert.equal(log.hoursUncapped, undefined);

  const none = await inT2("fxxt-no-hackatime", {}, { hackatimeProjects: [] });
  await assert.rejects(decide(REVIEWER, none.id, t2(2)), /an owner has to approve it/);
});

test("an update without a Hackatime answer is capped at the new hours Hackatime showed when it shipped", async () => {
  const project = await approved("fxxt-update-cap");
  await appStore.shipUpdate(MAKER, project.id, "added a settings screen", { claimedHours: 2.5 });
  await decide(REVIEWER, project.id, { stage: "t1", decision: "approved", checklist });
  await assert.rejects(decide(REVIEWER, project.id, t2(3)), /2.5h it showed when this shipped/);
  const done = await decide(REVIEWER, project.id, t2(2.5));
  assert.equal(done.project.approvedHours, 7.5);
  assert.equal(done.project.approvedShells, 37.5);
});

test("never-shipped drafts are left out of related projects and duplicate flags, and reviewers can't act on them", async () => {
  const shipped = await appStore.createProject(MAKER, fields("fxxt-shipped-repo", { codeUrl: "https://github.com/fxx-tests/victim" }));
  await appStore.setProjectStatus(MAKER, shipped.id, "submitted", {});
  const draft = await appStore.createProject(OTHER, fields("fxxt secret draft", { codeUrl: "https://github.com/fxx-tests/victim/tree/main", hackatimeProjects: [] }));

  for (const [viewer, role] of [[REVIEWER.slackId, "reviewer"], [ADMIN.slackId, "admin"]]) {
    const detail = await adminStore.reviewDetail(viewer, shipped.id, { role });
    assert.equal(detail.related.sameRepo.some((r) => r.id === draft.id), false, role);
    assert.equal(detail.flags.some((f) => f.code === "DUPLICATE_CODE_URL"), false, role);
  }
  const queue = await adminStore.reviewQueue(REVIEWER.slackId, { tab: "t1", q: "fxxt-shipped-repo" });
  assert.deepEqual(queue.projects.map((p) => p.id), [shipped.id]);
  assert.equal(queue.projects[0].flags.some((f) => f.code === "DUPLICATE_CODE_URL"), false);

  for (const body of [{ decision: "rejected", noteToMaker: "copy" }, { decision: "approved", checklist }, { decision: "changes", noteToMaker: "x" }]) {
    await assert.rejects(decide(REVIEWER, draft.id, body), (err) => err.status === 404 && err.message === "project not found");
  }
  await assert.rejects(adminStore.claim(REVIEWER, draft.id), (err) => err.status === 404);
  await assert.rejects(decide(ADMIN, draft.id, { decision: "rejected", noteToMaker: "copy" }), /a project that is building isn't in review/);

  await appStore.setProjectStatus(OTHER, draft.id, "submitted", {});
  const flagged = await adminStore.reviewDetail(REVIEWER.slackId, shipped.id, { role: "reviewer" });
  const duplicate = flagged.flags.find((f) => f.code === "DUPLICATE_CODE_URL");
  assert.equal(duplicate.title, `Another maker shipped this repo (#${draft.id})`);
});

test("projects shipped from the same pinned commit are duplicates even after a rename", async () => {
  const sha = "1f2e3d4c5b6a79881f2e3d4c5b6a79881f2e3d4c";
  const first = await appStore.createProject(MAKER, fields("fxxt-pinned", { codeUrl: "https://github.com/fxx-tests/before-rename" }));
  await appStore.setProjectStatus(MAKER, first.id, "submitted", { pin: { sha, branch: "main", url: "https://github.com/fxx-tests/before-rename/commit/x" } });
  const copy = await appStore.createProject(OTHER, fields("fxxt-pinned-copy", { codeUrl: "https://github.com/fxx-tests/after-rename" }));
  await appStore.setProjectStatus(OTHER, copy.id, "submitted", { pin: { sha, branch: "main", url: "https://github.com/fxx-tests/after-rename/commit/x" } });
  const other = await appStore.createProject(OTHER, fields("fxxt-pinned-other", { codeUrl: "https://github.com/fxx-tests/unrelated" }));
  await appStore.setProjectStatus(OTHER, other.id, "submitted", { pin: { sha: "aaaa3d4c5b6a79881f2e3d4c5b6a79881f2e3d4c", branch: "main", url: "https://github.com/fxx-tests/unrelated/commit/x" } });

  const detail = await adminStore.reviewDetail(REVIEWER.slackId, copy.id, { role: "reviewer" });
  assert.deepEqual(detail.related.sameRepo.map((r) => r.id), [first.id]);
  assert.ok(detail.flags.some((f) => f.code === "DUPLICATE_CODE_URL" && f.related.some((r) => r.id === first.id)));
  const unrelated = await adminStore.reviewDetail(REVIEWER.slackId, other.id, { role: "reviewer" });
  assert.equal(unrelated.related.sameRepo.length, 0);
});

test("reviewers don't see Airtable errors that name identity fields", () => {
  const push = { projectId: "1", status: "failed", attempts: 1, payload: { secret: true } };
  for (const name of Object.values(IDENTITY_FIELDS)) {
    const out = pushForViewer({ ...push, lastError: `Airtable 422 INVALID_VALUE_FOR_COLUMN (fields: Code URL, ${name})` }, "reviewer");
    assert.equal(out.lastError, IDENTITY_BLOCKED, name);
    assert.equal(out.identityBlocked, true, name);
  }
  const retrying = pushForViewer({ ...push, lastError: "attempt 2 failed, retrying: Airtable 422 INVALID_VALUE_FOR_COLUMN (fields: Email, Address (Line 1), ZIP / Postal Code)" }, "reviewer");
  assert.equal(retrying.lastError, `attempt 2 failed, retrying: ${IDENTITY_BLOCKED}`);
  const mixed = pushForViewer({ ...push, lastError: "not ready for Unified: description is missing; Airtable 422 INVALID_VALUE_FOR_COLUMN (fields: Country)" }, "reviewer");
  assert.equal(mixed.lastError, `not ready for Unified: description is missing; ${IDENTITY_BLOCKED}`);
  const plain = pushForViewer({ ...push, lastError: "Airtable 422 INVALID_VALUE_FOR_COLUMN (fields: Code URL, Playable URL)" }, "reviewer");
  assert.equal(plain.lastError, "Airtable 422 INVALID_VALUE_FOR_COLUMN (fields: Code URL, Playable URL)");
  assert.equal(plain.identityBlocked, false);
  const admin = pushForViewer({ ...push, lastError: "Airtable 422 INVALID_VALUE_FOR_COLUMN (fields: Email)" }, "admin");
  assert.equal(admin.lastError, "Airtable 422 INVALID_VALUE_FOR_COLUMN (fields: Email)");
  assert.equal(admin.identityBlocked, true);
});

test("an update keeps a copy of the approved version from the moment it ships", async () => {
  const project = await approved("fxxt-snapshot");
  const before = await row(project.id);
  await appStore.setGalleryVisibility(MAKER, project.id, false);
  await appStore.shipUpdate(MAKER, project.id, "added a settings screen", {});
  const saved = (await row(project.id)).approved_snapshot;
  assert.equal(saved.name, "fxxt-snapshot");
  assert.deepEqual(saved.hackatime_projects, ["fxxt-app"]);
  assert.equal(saved.used_ai, false);
  assert.equal(new Date(saved.reviewed_at).getTime(), before.reviewed_at.getTime());
  assert.equal("show_in_gallery" in saved, false);

  await decide(REVIEWER, project.id, { stage: "t1", decision: "changes", noteToMaker: "show the new screen", checklist: {} });
  await appStore.updateProject(MAKER, project.id, fields("fxxt-swapped", { demoUrl: "https://example.com/payload.exe", showInGallery: true }));
  await appStore.setProjectStatus(MAKER, project.id, "submitted", {});
  await decide(REVIEWER, project.id, { stage: "t1", decision: "rejected", noteToMaker: "not an update of this project", checklist: {} });
  const after = await row(project.id);
  assert.equal(after.status, "approved");
  assert.equal(after.name, "fxxt-snapshot");
  assert.equal(after.demo_url, before.demo_url);
  assert.equal(after.show_in_gallery, true);
});

test("updates in review at deploy get a snapshot when nothing could have changed, otherwise they can't be rejected", async () => {
  const legacy = async (name) => {
    const project = await approved(name);
    const approvedAt = (await row(project.id)).reviewed_at;
    await db.query(
      "INSERT INTO project_reviews (project_id, stage, reviewer_slack_id, decision, approved_hours, tracked_hours, technical_notes, created_at) VALUES ($1, 't2', $2, 'approved', 5, 5, 'notes', $3)",
      [project.id, REVIEWER.slackId, approvedAt],
    );
    await appStore.shipUpdate(MAKER, project.id, "added a settings screen", {});
    await db.query("UPDATE projects SET approved_snapshot = NULL WHERE id = $1", [project.id]);
    return { ...project, approvedAt };
  };

  const untouched = await legacy("fxxt-legacy-clean");
  await decide(REVIEWER, untouched.id, { stage: "t1", decision: "approved", checklist });
  await db.query("UPDATE projects SET approved_snapshot = NULL WHERE id = $1", [untouched.id]);
  const edited = await legacy("fxxt-legacy-edited");
  await db.query("INSERT INTO project_reviews (project_id, stage, reviewer_slack_id, decision, note_to_maker) VALUES ($1, 't1', $2, 'changes', 'more')", [edited.id, REVIEWER.slackId]);
  await db.query("UPDATE projects SET status = 'changes', review_stage = NULL WHERE id = $1", [edited.id]);
  await appStore.updateProject(MAKER, edited.id, fields("fxxt-legacy-swapped", { demoUrl: "https://example.com/payload.exe" }));
  await appStore.setProjectStatus(MAKER, edited.id, "submitted", {});
  assert.equal((await row(edited.id)).approved_snapshot, null);

  await db.query(REVIEW_SCHEMA);
  const backfilled = (await row(untouched.id)).approved_snapshot;
  assert.equal(backfilled.name, "fxxt-legacy-clean");
  assert.equal(new Date(backfilled.reviewed_at).getTime(), untouched.approvedAt.getTime());
  assert.equal((await row(edited.id)).approved_snapshot, null);

  await decide(REVIEWER, untouched.id, { stage: "t2", decision: "rejected", noteToMaker: "no real progress" });
  const restored = await row(untouched.id);
  assert.equal(restored.status, "approved");
  assert.equal(restored.reviewed_at.getTime(), untouched.approvedAt.getTime());

  await assert.rejects(decide(REVIEWER, edited.id, { stage: "t1", decision: "rejected", noteToMaker: "not an update" }), /ask for changes or approve it instead/);
  const kept = await row(edited.id);
  assert.equal(kept.status, "submitted");
  assert.equal(kept.is_update, true);
  assert.equal(kept.name, "fxxt-legacy-swapped");
  await decide(REVIEWER, edited.id, { stage: "t1", decision: "changes", noteToMaker: "put the original back" });
  assert.equal((await row(edited.id)).approved_snapshot, null);
});

test("shipping needs a Hackatime project whenever Hackatime is configured", async () => {
  const draft = await appStore.createProject(MAKER, fields("fxxt-ship-empty", { hackatimeProjects: [] }));
  const update = await approved("fxxt-update-empty", { hackatimeProjects: [] });
  process.env.HACKATIME_CLIENT_ID = "test-client";
  process.env.HACKATIME_CLIENT_SECRET = "test-secret";
  try {
    await hackatimeStore.save(MAKER, { accessToken: "test-token", refreshToken: null, expiresAt: null, scope: "profile read", hackatimeUserId: 1 });
    assert.equal((await call("/api/projects")).body.hackatimeRequired, true);
    const shipped = await call(`/api/projects/status?id=${draft.id}`, "POST", { status: "submitted" });
    assert.equal(shipped.status, 409);
    assert.equal(shipped.body.error, "pick the Hackatime project you tracked this in before shipping it");
    const updated = await call(`/api/projects/update?id=${update.id}`, "POST", { note: "added a settings screen and saved themes" });
    assert.equal(updated.status, 409);
    assert.match(updated.body.error, /lists no Hackatime project/);
    assert.equal((await row(draft.id)).status, "building");
    assert.equal((await row(update.id)).is_update, false);
  } finally {
    delete process.env.HACKATIME_CLIENT_ID;
    delete process.env.HACKATIME_CLIENT_SECRET;
  }
  assert.equal((await call("/api/projects")).body.hackatimeRequired, false);
  const local = await call(`/api/projects/status?id=${draft.id}`, "POST", { status: "submitted" });
  assert.equal(local.status, 200, JSON.stringify(local.body));
  assert.equal((await row(draft.id)).status, "submitted");
});

import "./_db-guard.mjs";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";

for (const file of [".env.local", ".env"]) if (existsSync(file)) process.loadEnvFile(file);
for (const key of ["SLACK_BOT_TOKEN", "SLACK_APP_TOKEN", "HACKATIME_CLIENT_ID", "HACKATIME_CLIENT_SECRET", "UNIFIED_AIRTABLE_API_KEY"]) delete process.env[key];
process.env.SLACK_SYNC = "off";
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

const { appStore } = await import("../server/app-store.mjs");
const { adminStore } = await import("../server/admin-store.mjs");
const { rsvpStore } = await import("../server/rsvp-store.mjs");

const MAKER = "UFAKEFIXDH1";
const REVIEWER = { slackId: "UFAKEFIXDHR", name: "Test Reviewer", role: "reviewer" };

let db;
const fetched = [];

async function cleanup() {
  await db.query("DELETE FROM project_reviews WHERE reviewer_slack_id LIKE 'UFAKEFIXDH%'");
  await db.query("DELETE FROM admin_log WHERE actor_slack_id LIKE 'UFAKEFIXDH%' OR user_slack_id LIKE 'UFAKEFIXDH%'");
  await db.query("DELETE FROM shell_adjustments WHERE slack_id LIKE 'UFAKEFIXDH%'");
  await db.query("DELETE FROM projects WHERE slack_id LIKE 'UFAKEFIXDH%'");
}

const hackatime = (hoursTracked) => ({ fetchedAt: new Date().toISOString(), hackatime: { status: "ok", since: null, totalSeconds: hoursTracked * 3600, challengeSeconds: null, hackatimeUserId: "42", projects: [] } });

before(async () => {
  db = await adminStore.db();
  await rsvpStore.db();
  await cleanup();
  globalThis.__ttyEvidenceStub = {
    cached: () => null,
    fetch: (project) => {
      fetched.push(project.id);
      return hackatime(project.name.endsWith("-update") ? 9 : 4);
    },
  };
});

after(async () => {
  delete globalThis.__ttyEvidenceStub;
  await cleanup();
});

const fields = (name) => ({
  name,
  description: "a terminal app with a renderer",
  codeUrl: "https://github.com/tty-tests/hours-cap",
  demoUrl: "https://example.com/app",
  hackatimeProjects: ["tstfix-app"],
  usedAi: false,
  aiUsage: "",
  screenshotUrl: "https://tty.hackclub.com/prizes/aseprite.jpg",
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
const decide = (id, body) => adminStore.decide(REVIEWER, id, body, { appUrl: "http://localhost" });
const logOf = async (id) => (await db.query("SELECT details FROM admin_log WHERE target = $1 AND action = 'review.t2.approved'", [`project:${id}`])).rows[0]?.details;

test("a first ship can't be approved for more hours than Hackatime shows, fetched when not cached", async () => {
  const project = await appStore.createProject(MAKER, fields("tstfix-capped"));
  await appStore.setProjectStatus(MAKER, project.id, "submitted", { shellRate: 5 });
  await decide(project.id, { stage: "t1", decision: "approved", checklist });
  await assert.rejects(decide(project.id, t2(1000)), /Hackatime shows about 4h/);
  assert.ok(fetched.includes(project.id));
  assert.equal((await db.query("SELECT status FROM projects WHERE id = $1", [project.id])).rows[0].status, "submitted");
  const done = await decide(project.id, t2(4));
  assert.equal(done.project.status, "approved");
  assert.equal(done.project.approvedShells, 20);
  assert.equal((await logOf(project.id)).hoursUncapped, undefined);
});

test("an update counts only Hackatime time since the last approval", async () => {
  const project = await appStore.createProject(MAKER, fields("tstfix-capped-update"));
  await db.query("UPDATE projects SET status = 'approved', approved_hours = 5, approved_shells = 25, shell_rate = 5, tracked_baseline = 6, reviewed_at = now() WHERE id = $1", [project.id]);
  await appStore.shipUpdate(MAKER, project.id, "added a settings screen", {});
  await decide(project.id, { stage: "t1", decision: "approved", checklist });
  await assert.rejects(decide(project.id, t2(5)), /about 3h on Hackatime/);
  const done = await decide(project.id, t2(3));
  assert.equal(done.project.approvedHours, 8);
});

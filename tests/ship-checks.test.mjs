import "./_db-guard.mjs";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync } from "node:fs";

for (const file of [".env.local", ".env"]) if (existsSync(file)) process.loadEnvFile(file);
for (const key of ["SLACK_BOT_TOKEN", "SLACK_APP_TOKEN", "HACKATIME_CLIENT_ID", "HACKATIME_CLIENT_SECRET", "UNIFIED_AIRTABLE_API_KEY"]) delete process.env[key];
process.env.SLACK_SYNC = "off";
process.env.DEV_USER = "UFAKETST001:Test Maker";
delete process.env.NODE_ENV;

const { appRoutes, resetShipAttempts } = await import("../server/app-api.mjs");
const { appStore } = await import("../server/app-store.mjs");
const { adminStore } = await import("../server/admin-store.mjs");
const { createChallenge, updateChallenge, activeChallenges } = await import("../server/challenges.mjs");
const { repoHost, clearInspectCache, inspectRepo, shipProblems, shipMessage, parseRepoUrl } = await import("../server/repo-host.mjs");
const { loadFinalReview, additionalJustification } = await import("../server/unified.mjs");
const { rsvpStore } = await import("../server/rsvp-store.mjs");
const { FAST_PASS_HOURS, waitMinutes, perReviewMinutes, DEFAULT_REVIEW_MINUTES } = await import("../server/queue-config.mjs");
const { formatWait } = await import("../src/lib/queue-wait.mjs");

let hostImpl = repoHost.fetch;
Object.defineProperty(repoHost, "fetch", {
  configurable: true,
  get: () => hostImpl,
  set(fn) {
    hostImpl = fn;
    clearInspectCache();
    resetShipAttempts();
  },
});

const MAKER = "UFAKETST001";
const MAKER2 = "UFAKETST002";
const REVIEWER = { slackId: "UFAKETSTREV", name: "Test Reviewer" };
const SLUG = "tstship-launch";
const REPO = "https://github.com/tty-tests/app";
const SHA = "a".repeat(40);

const json = (body, status = 200) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
const LONG = "x".repeat(400);

function githubStub({ license = { spdx_id: "MIT" }, files, readme = LONG.length, head = SHA, fail = false } = {}) {
  return async (url) => {
    if (fail) throw new Error("offline");
    if (/\/repos\/tty-tests\/app$/.test(url)) return json({ private: false, default_branch: "main", license });
    if (/\/branches\/main$/.test(url)) return json({ commit: { sha: head } });
    if (/\/contents\?ref=main$/.test(url)) return json(files ?? [{ name: "README.md", type: "file", size: readme }, ...(license ? [{ name: "LICENSE", type: "file", size: 1000 }] : [])]);
    return json({}, 404);
  };
}

let db;
let server;
let origin;

async function cleanup() {
  await db.query("DELETE FROM shell_adjustments WHERE slack_id LIKE 'UFAKETST%'");
  await db.query("DELETE FROM project_reviews WHERE reviewer_slack_id LIKE 'UFAKETST%'");
  await db.query("DELETE FROM admin_log WHERE actor_slack_id LIKE 'UFAKETST%'");
  await db.query("DELETE FROM projects WHERE slack_id LIKE 'UFAKETST%'");
  await db.query("DELETE FROM challenges WHERE slug LIKE 'tstship-%'");
}

before(async () => {
  db = await adminStore.db();
  await cleanup();
  await rsvpStore.db();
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
  await cleanup();
  server.close();
  await db.end?.().catch(() => {});
});

const call = async (path, method = "GET", body) => {
  const res = await fetch(`${origin}${path}`, { method, headers: { origin, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null) };
};

const makeProject = async (slackId, name, extra = {}) =>
  appStore.createProject(slackId, { name, description: "a terminal app", codeUrl: REPO, demoUrl: "https://example.com/app", hackatimeProjects: [], usedAi: false, aiUsage: "", screenshotUrl: "https://tty.hackclub.com/prizes/aseprite.jpg", ...extra });

test("repo urls parse for GitHub, GitLab and Codeberg only", () => {
  assert.deepEqual(parseRepoUrl("https://github.com/a/b/tree/main").path, "a/b");
  assert.equal(parseRepoUrl("https://gitlab.com/g/sub/proj/-/tree/main").path, "g/sub/proj");
  assert.equal(parseRepoUrl("https://codeberg.org/a/b.git").repo, "b");
  assert.equal(parseRepoUrl("https://bitbucket.org/a/b"), null);
  assert.equal(parseRepoUrl("https://github.com/a"), null);
});

test("pins the default branch head through a stubbed host API", async () => {
  repoHost.fetch = githubStub();
  const result = await inspectRepo(REPO);
  assert.equal(result.state, "ok");
  assert.equal(result.sha, SHA);
  assert.equal(result.url, `${REPO}/commit/${SHA}`);
  assert.deepEqual(shipProblems(result), { refuse: [], unavailable: false });
});

test("gitlab and codeberg heads and licences are read", async () => {
  repoHost.fetch = async (url) => {
    if (url.includes("gitlab.com/api/v4/projects/g%2Fp?")) return json({ visibility: "public", default_branch: "main", license: { name: "MIT License" } });
    if (url.includes("/repository/branches/main")) return json({ commit: { id: "b".repeat(40) } });
    if (url.includes("/repository/tree")) return json([{ name: "README.md", type: "blob" }]);
    if (url.includes("/files/README.md/raw")) return json(LONG);
    return json({}, 404);
  };
  const gl = await inspectRepo("https://gitlab.com/g/p");
  assert.equal(gl.url, `https://gitlab.com/g/p/-/commit/${"b".repeat(40)}`);
  assert.equal(gl.license.ok, true);
  assert.equal(gl.readme.ok, true);
  repoHost.fetch = async (url) => {
    if (/repos\/o\/r$/.test(url)) return json({ private: false, default_branch: "main" });
    if (/branches\/main$/.test(url)) return json({ commit: { id: "c".repeat(40) } });
    if (/contents\?ref=main$/.test(url)) return json([{ name: "README", type: "file", size: 900 }, { name: "COPYING", type: "file", size: 10 }]);
    return json({}, 404);
  };
  const cb = await inspectRepo("https://codeberg.org/o/r");
  assert.equal(cb.url, `https://codeberg.org/o/r/commit/${"c".repeat(40)}`);
  assert.equal(cb.license.ok, true);
});

test("host responses are read with a size cap", async () => {
  repoHost.fetch = async (url) => (/repos\/tty-tests\/app$/.test(url) ? new Response("x".repeat(2 * 1024 * 1024)) : json({}, 404));
  assert.equal((await inspectRepo(REPO)).state, "unavailable");
  repoHost.fetch = async () => new Response("x", { headers: { "content-length": "99999999" } });
  assert.equal((await inspectRepo(REPO)).state, "unavailable");
});

test("refuses a missing licence and README by name, passes through when the API is down", async () => {
  repoHost.fetch = githubStub({ license: null, files: [{ name: "main.go", type: "file", size: 5 }] });
  const missing = shipProblems(await inspectRepo(REPO));
  assert.equal(missing.refuse.length, 2);
  assert.match(shipMessage(missing.refuse), /open-source licence.*README/);
  repoHost.fetch = githubStub({ readme: 20 });
  assert.match(shipProblems(await inspectRepo(REPO)).refuse[0], /real content/);
  repoHost.fetch = githubStub({ fail: true });
  const down = shipProblems(await inspectRepo(REPO));
  assert.deepEqual(down, { refuse: [], unavailable: true });
  repoHost.fetch = async () => json({}, 404);
  assert.match(shipProblems(await inspectRepo(REPO)).refuse[0], /public code repo/);
  assert.match(shipProblems(await inspectRepo("https://example.com/a/b")).refuse[0], /GitHub, GitLab or Codeberg/);
});

test("shipping over HTTP stores the pin, refuses a bare repo, and flags an unavailable host", async () => {
  repoHost.fetch = githubStub({ license: null, files: [] });
  const bare = await makeProject(MAKER, "tstship-bare");
  const refused = await call(`/api/projects/status?id=${bare.id}`, "POST", { status: "submitted" });
  assert.equal(refused.status, 409);
  assert.match(refused.body.error, /^can't ship yet, it needs an open-source licence .* and a README/);
  assert.equal((await appStore.listProjects(MAKER)).find((p) => p.id === bare.id).status, "building");

  repoHost.fetch = githubStub();
  const ok = await call(`/api/projects/status?id=${bare.id}`, "POST", { status: "submitted" });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.project.pinnedSha, SHA);
  assert.equal(ok.body.project.pinnedUrl, `${REPO}/commit/${SHA}`);

  repoHost.fetch = githubStub({ fail: true });
  const flagged = await makeProject(MAKER, "tstship-down");
  const shipped = await call(`/api/projects/status?id=${flagged.id}`, "POST", { status: "submitted" });
  assert.equal(shipped.status, 200);
  assert.equal(shipped.body.project.pinnedSha, null);
  const detail = await adminStore.reviewDetail(REVIEWER.slackId, flagged.id);
  assert.ok(detail.flags.some((f) => f.code === "NO_PINNED_COMMIT"));
  assert.ok(detail.flags.some((f) => f.code === "SHIP_CHECKS_SKIPPED"));
  const pinned = await adminStore.reviewDetail(REVIEWER.slackId, bare.id);
  assert.equal(pinned.project.pinnedSha, SHA);
  assert.ok(!pinned.flags.some((f) => f.code === "NO_PINNED_COMMIT"));
});

test("new commits since ship are flagged from the live head", async () => {
  const { evidenceFlags } = await import("../server/review-evidence.mjs");
  const project = { pinnedSha: SHA, codeUrl: REPO, demoUrl: "", hackatimeProjects: [], user: { slackId: MAKER } };
  const moved = evidenceFlags(project, { checks: { state: "ok", sha: "d".repeat(40), license: { ok: true }, readme: { ok: true } } });
  assert.ok(moved.some((f) => f.code === "NEW_COMMITS_SINCE_SHIP"));
  const same = evidenceFlags(project, { checks: { state: "ok", sha: SHA, license: { ok: true }, readme: { ok: true } } });
  assert.ok(!same.some((f) => f.code === "NEW_COMMITS_SINCE_SHIP"));
});

test("the Unified justification carries the pinned commit and no multiplied hours", async () => {
  const text = additionalJustification({ projectId: "1", recordKey: "k".repeat(32), approvedHours: 5, trackedHours: 6, aiDeclaration: "", pinnedUrl: `${REPO}/commit/${SHA}`, justification: "", additionalJustification: "", reviewedAt: new Date(), previousHours: null, updateNote: "" });
  assert.ok(text.includes(`${REPO}/commit/${SHA}`));
  assert.ok(text.includes("5 hours approved"));
});

test("fast pass sorts first within the queue and queue position math holds", async () => {
  repoHost.fetch = githubStub();
  const ids = {};
  for (const [name, claimed, minutesAgo] of [["tstship-slow-old", 3, 50], ["tstship-fast-late", FAST_PASS_HOURS, 10], ["tstship-edge-fast", FAST_PASS_HOURS + 5, 30], ["tstship-slow-new", 9.99, 5]]) {
    const project = await makeProject(MAKER2, name);
    await appStore.setProjectStatus(MAKER2, project.id, "submitted", { claimedHours: claimed });
    await db.query("UPDATE projects SET submitted_at = now() - make_interval(mins => $2) WHERE id = $1", [project.id, minutesAgo]);
    ids[name] = project.id;
  }
  const queue = await adminStore.reviewQueue(REVIEWER.slackId, { tab: "t1", q: "tstship-", offset: 0 });
  const mine = queue.projects.filter((p) => p.user.slackId === MAKER2).map((p) => p.name);
  assert.deepEqual(mine, ["tstship-edge-fast", "tstship-fast-late", "tstship-slow-old", "tstship-slow-new"]);
  assert.deepEqual(queue.projects.filter((p) => p.user.slackId === MAKER2).map((p) => p.fastPass), [true, true, false, false]);

  const status = await adminStore.queueStatus(MAKER2);
  const positions = Object.values(status.projects).map((p) => p.position).sort((a, b) => a - b);
  assert.equal(new Set(positions).size, 4);
  assert.ok(status.projects[ids["tstship-edge-fast"]].position < status.projects[ids["tstship-fast-late"]].position);
  assert.ok(status.projects[ids["tstship-fast-late"]].position < status.projects[ids["tstship-slow-old"]].position);
  assert.ok(status.projects[ids["tstship-slow-old"]].position < status.projects[ids["tstship-slow-new"]].position);
  const first = status.projects[ids["tstship-edge-fast"]];
  assert.equal(first.waitMinutes, waitMinutes({ stage: "t1", position: first.position, perReview: status.queue.perReviewMinutes }));
  assert.equal(status.queue.busy, status.queue.length >= 25);
});

test("wait math, defaults and formatting", () => {
  assert.equal(waitMinutes({ stage: "t1", position: 1, perReview: 15 }), 30);
  assert.equal(waitMinutes({ stage: "t1", position: 4, perReview: 10 }), 50);
  assert.equal(waitMinutes({ stage: "t2", position: 3, perReview: 10 }), 30);
  assert.equal(perReviewMinutes(null, 0), DEFAULT_REVIEW_MINUTES);
  assert.equal(perReviewMinutes(7, 2), DEFAULT_REVIEW_MINUTES);
  assert.equal(perReviewMinutes(7, 20), 7);
  assert.equal(perReviewMinutes(500, 20), 120);
  assert.equal(formatWait(30), "about 30 minutes");
  assert.equal(formatWait(180), "about 3 hours");
  assert.equal(formatWait(2880), "about 2 days");
});

test("the challenge multiplier is credited only before the deadline, and Unified keeps real hours", async () => {
  const admin = { slackId: "UFAKETSTADM", name: "Test Admin" };
  const day = 86_400_000;
  const owners = process.env.ADMIN_SLACK_IDS;
  process.env.ADMIN_SLACK_IDS = [owners, admin.slackId].filter(Boolean).join(",");
  const created = await createChallenge(admin, { slug: SLUG, title: "Launch week", description: "d", multiplier: 1.1, startsAt: new Date(Date.now() - day).toISOString(), endsAt: new Date(Date.now() + day).toISOString() });
  assert.equal(created.challenge.running, true);
  assert.ok((await activeChallenges()).some((c) => c.slug === SLUG));
  repoHost.fetch = githubStub();

  const early = await makeProject(MAKER, "tstship-early", { challengeSlug: SLUG });
  const earlyShip = await call(`/api/projects/status?id=${early.id}`, "POST", { status: "submitted" });
  assert.deepEqual(earlyShip.body.challenge, { slug: SLUG, applied: true });
  assert.equal(earlyShip.body.project.challengeMultiplier, 1.1);
  const rate = earlyShip.body.project.shellRate;
  assert.ok(rate > 0);

  await updateChallenge(admin, SLUG, { endsAt: new Date(Date.now() - 1000).toISOString(), startsAt: new Date(Date.now() - day).toISOString() });
  const late = await makeProject(MAKER, "tstship-late", { challengeSlug: SLUG });
  const lateShip = await call(`/api/projects/status?id=${late.id}`, "POST", { status: "submitted" });
  assert.deepEqual(lateShip.body.challenge, { slug: SLUG, applied: false });
  assert.equal(lateShip.body.project.challengeMultiplier, null);
  const entering = await call("/api/projects", "POST", { name: "tstship-x", usedAi: false, challengeSlug: SLUG });
  assert.equal(entering.status, 400);

  const checklist = Object.fromEntries(Array.from({ length: 16 }, (_, i) => [i + 1, true]));
  const t2 = (id, hours) => ({ decision: "approved", trackedHours: hours, approvedHours: hours, challengeHours: hours, hackatimeRanges: "app 1/1/2026-1/2/2026", technicalNotes: "A custom renderer with keyboard navigation, config loading and saved state.", justification: "Matches the commit history.", noteToMaker: "nice", duplicateJustification: "test projects share a repo" });
  await db.query("UPDATE projects SET claimed_hours = 5 WHERE id = ANY($1::bigint[])", [[early.id, late.id]]);
  for (const project of [early, late]) {
    await adminStore.decide(REVIEWER, project.id, { decision: "approved", checklist, stage: "t1" }, { appUrl: origin });
    const done = await adminStore.decide(REVIEWER, project.id, { ...t2(project.id, 5), stage: "t2" }, { appUrl: origin });
    assert.equal(done.project.status, "approved");
    assert.equal(done.project.approvedHours, 5);
  }
  const bonus = async (slackId, ref) => (await db.query("SELECT amount FROM shell_adjustments WHERE slack_id = $1 AND kind = 'challenge' AND ref LIKE $2", [slackId, `${ref}:%`])).rows.map((r) => Number(r.amount));
  assert.deepEqual(await bonus(MAKER, early.id), [Math.round(5 * 0.1 * rate * 100) / 100]);
  assert.deepEqual(await bonus(MAKER, late.id), []);
  const balance = await appStore.balance(MAKER);
  assert.equal(balance.approved, 10 * rate);
  assert.equal(balance.adjustments, Math.round(5 * 0.1 * rate * 100) / 100);
  assert.equal(balance.available, Math.round((10 * rate + 5 * 0.1 * rate) * 100) / 100);

  const final = await loadFinalReview(db, early.id);
  assert.equal(final.approvedHours, 5);
  const row = (await db.query("SELECT approved_hours FROM projects WHERE id = $1", [early.id])).rows[0];
  assert.equal(Number(row.approved_hours), 5);

  const reverted = await adminStore.decide(REVIEWER, early.id, { decision: "reverted", internalNote: "test revert", stage: "approved" }, { appUrl: origin });
  assert.equal(reverted.balance.adjustments, 0);
  assert.equal(reverted.balance.approved, 5 * rate);
});

const limited = (headers, status = 403) => async () => new Response("{}", { status, headers });

test("a GitHub rate limit is its own state, never a pass for the licence and README check", async () => {
  for (const answer of [limited({ "x-ratelimit-remaining": "0" }), limited({ "retry-after": "60" }), limited({}, 429)]) {
    repoHost.fetch = answer;
    const result = await inspectRepo(REPO);
    assert.equal(result.state, "rate_limited");
    assert.deepEqual(shipProblems(result), { refuse: [], unavailable: true, busy: true });
  }
  repoHost.fetch = limited({});
  assert.equal((await inspectRepo(REPO)).state, "unavailable");
  repoHost.fetch = async () => new Response("{}", { status: 502 });
  assert.equal((await inspectRepo(REPO)).state, "unavailable");
});

test("a rate limit that hits after the repo lookup is still rate_limited", async () => {
  const ok = githubStub();
  repoHost.fetch = async (url) => (/\/contents\?ref=main$/.test(url) ? new Response("{}", { status: 403, headers: { "x-ratelimit-remaining": "0" } }) : ok(url));
  assert.equal((await inspectRepo(REPO)).state, "rate_limited");
});

test("shipping while GitHub is rate limiting is refused with a retry message, and works once it recovers", async () => {
  repoHost.fetch = limited({ "x-ratelimit-remaining": "0" });
  const project = await makeProject(MAKER, "tstship-busy");
  const refused = await call(`/api/projects/status?id=${project.id}`, "POST", { status: "submitted" });
  assert.equal(refused.status, 429);
  assert.equal(refused.body.error, "GitHub is busy, try again in a few minutes");
  assert.equal((await appStore.listProjects(MAKER)).find((p) => p.id === project.id).status, "building");
  repoHost.fetch = githubStub();
  assert.equal((await call(`/api/projects/status?id=${project.id}`, "POST", { status: "submitted" })).status, 200);
});

test("inspections are cached for a minute per repo, failures are not", async () => {
  let hits = 0;
  const stub = githubStub();
  repoHost.fetch = async (url) => {
    hits += 1;
    return stub(url);
  };
  const { cachedInspectRepo } = await import("../server/repo-host.mjs");
  await cachedInspectRepo(REPO);
  const after = hits;
  assert.ok(after > 0);
  await cachedInspectRepo(`${REPO}/`);
  await cachedInspectRepo(REPO.toUpperCase().replace("HTTPS", "https"));
  assert.equal(hits, after);
  repoHost.fetch = githubStub({ fail: true });
  await cachedInspectRepo(REPO);
  repoHost.fetch = async () => {
    hits += 1;
    return new Response("{}", { status: 502 });
  };
  const before = hits;
  await cachedInspectRepo("https://github.com/tty-tests/other");
  await cachedInspectRepo("https://github.com/tty-tests/other");
  assert.ok(hits - before >= 2);
});

test("a maker gets 5 ship attempts a minute before any host call is made", async () => {
  let hits = 0;
  repoHost.fetch = async () => {
    hits += 1;
    return json({}, 404);
  };
  const project = await makeProject(MAKER, "tstship-flood");
  const statuses = [];
  for (let i = 0; i < 7; i++) statuses.push((await call(`/api/projects/status?id=${project.id}`, "POST", { status: "submitted" })).status);
  assert.deepEqual(statuses, [409, 409, 409, 409, 409, 429, 429]);
  const spent = hits;
  await call(`/api/projects/status?id=${project.id}`, "POST", { status: "submitted" });
  assert.equal(hits, spent);
});

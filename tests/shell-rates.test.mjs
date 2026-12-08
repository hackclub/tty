import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";

for (const file of [".env.local", ".env"]) if (existsSync(file)) process.loadEnvFile(file);
for (const key of ["SLACK_BOT_TOKEN", "SLACK_APP_TOKEN", "HACKATIME_CLIENT_ID", "HACKATIME_CLIENT_SECRET", "UNIFIED_AIRTABLE_API_KEY"]) delete process.env[key];
process.env.SLACK_SYNC = "off";
delete process.env.NODE_ENV;

const { appStore } = await import("../server/app-store.mjs");
const { adminStore } = await import("../server/admin-store.mjs");
const { createChallenge } = await import("../server/challenges.mjs");
const { getRates, setRates, currentRate, rateAt } = await import("../server/rates.mjs");
const { listPrizes, priceFor, catalogEntry } = await import("../server/prize-store.mjs");
const { shellsFor, orderShells, earnedShells } = await import("../src/lib/shells.mjs");
const { rsvpStore } = await import("../server/rsvp-store.mjs");

const MAKER = "UFAKETSR001";
const REVIEWER = { slackId: "UFAKETSRREV", name: "Test Reviewer" };
const ADMIN = { slackId: "UFAKETSRADM", name: "Test Admin" };
const HOUR = 3_600_000;
const SLUG = "tstrate-event";

let db;
let originalRates;

async function cleanup() {
  await db.query("DELETE FROM shell_adjustments WHERE slack_id LIKE 'UFAKETSR%'");
  await db.query("DELETE FROM project_reviews WHERE reviewer_slack_id LIKE 'UFAKETSR%'");
  await db.query("DELETE FROM admin_log WHERE actor_slack_id LIKE 'UFAKETSR%'");
  await db.query("DELETE FROM projects WHERE slack_id LIKE 'UFAKETSR%'");
  await db.query("DELETE FROM challenges WHERE slug LIKE 'tstrate-%'");
}

before(async () => {
  db = await adminStore.db();
  await rsvpStore.db();
  originalRates = await getRates();
  await cleanup();
  process.env.ADMIN_SLACK_IDS = [process.env.ADMIN_SLACK_IDS, ADMIN.slackId].filter(Boolean).join(",");
});

after(async () => {
  await setRates({
    baseRate: originalRates.baseRate,
    promoRate: originalRates.promoRate,
    promoStartsAt: originalRates.promoStartsAt,
    promoEndsAt: originalRates.promoEndsAt,
  });
  await cleanup();
  await db.end?.().catch(() => {});
});

const fields = (name, extra = {}) => ({
  name,
  description: "a terminal app",
  codeUrl: "https://github.com/tty-tests/rates",
  demoUrl: "https://example.com/app",
  hackatimeProjects: [],
  usedAi: false,
  aiUsage: "",
  screenshotUrl: "https://tty.hackclub.com/prizes/aseprite.jpg",
  ...extra,
});

const checklist = Object.fromEntries(Array.from({ length: 16 }, (_, i) => [i + 1, true]));

const t2 = (hours, extra = {}) => ({
  stage: "t2",
  decision: "approved",
  trackedHours: hours,
  approvedHours: hours,
  hackatimeRanges: "app 1/1/2026-1/2/2026",
  technicalNotes: "A custom renderer with keyboard navigation, config loading and saved state.",
  justification: "Matches the commit history.",
  noteToMaker: "nice",
  duplicateJustification: "test projects share a repo",
  ...extra,
});

const t1 = { stage: "t1", decision: "approved", checklist };
const decide = (id, body) => adminStore.decide(REVIEWER, id, body, { appUrl: "http://localhost" });
const row = async (id) => (await db.query("SELECT * FROM projects WHERE id = $1", [id])).rows[0];
const num = (value) => Number(value);

const eventRates = (now) => ({ baseRate: 5, promoRate: 7, promoStartsAt: new Date(now - HOUR), promoEndsAt: new Date(now + HOUR) });

test("a prize costs its dollar value in shells, whatever the earn rate is", async () => {
  assert.equal(shellsFor(1000), 10);
  assert.equal(shellsFor(1), 0.01);
  assert.equal(orderShells(1250, 3), 37.5);
  assert.equal(earnedShells(2.5, 7), 17.5);
  await setRates({ baseRate: 5, promoRate: null, promoStartsAt: null, promoEndsAt: null });
  const prize = (await listPrizes()).find((p) => p.active && p.valueCents > 0);
  const quiet = await priceFor(prize, null, 2);
  await setRates(eventRates(Date.now()));
  const during = await priceFor(prize, null, 2);
  assert.equal(quiet.shells, (prize.valueCents * 2) / 100);
  assert.equal(during.shells, quiet.shells);
  assert.equal(during.rate, 1);
  assert.equal(during.valueCents, prize.valueCents * 2);
  const entry = catalogEntry(prize, null);
  assert.equal(entry.shells, prize.valueCents / 100);
  assert.equal("valueCents" in entry, false);
  assert.equal("regularShells" in entry, false);
});

test("a project shipped during the event keeps the event rate when approved after it ends", async () => {
  await setRates(eventRates(Date.now()));
  assert.equal(await currentRate(), 7);
  const project = await appStore.createProject(MAKER, fields("tstrate-event-ship"));
  const shipped = await appStore.setProjectStatus(MAKER, project.id, "submitted", { shellRate: await currentRate() });
  assert.equal(shipped.shellRate, 7);

  await setRates({ baseRate: 5, promoRate: null, promoStartsAt: null, promoEndsAt: null });
  assert.equal(await currentRate(), 5);
  await decide(project.id, t1);
  const done = await decide(project.id, t2(4));
  assert.equal(done.approvedShells, 28);
  const stored = await row(project.id);
  assert.equal(num(stored.approved_shells), 28);
  assert.equal(num(stored.approved_hours), 4);
  assert.equal(num(stored.shell_rate), 7);
  assert.equal(done.balance.approved, 28);
});

test("a re-ship after changes never lowers the rate and keeps a still-valid challenge multiplier", async () => {
  const project = await appStore.createProject(MAKER, fields("tstrate-reship", { challengeSlug: SLUG }));
  await appStore.setProjectStatus(MAKER, project.id, "submitted", { shellRate: 7, challengeMultiplier: 1.5 });
  await decide(project.id, { stage: "t1", decision: "changes", noteToMaker: "add a readme", checklist: {} });
  assert.equal((await row(project.id)).status, "changes");

  const again = await appStore.setProjectStatus(MAKER, project.id, "submitted", { shellRate: 5, challengeMultiplier: null });
  assert.equal(again.shellRate, 7);
  assert.equal(again.challengeMultiplier, 1.5);

  await decide(project.id, { stage: "t1", decision: "changes", noteToMaker: "one more thing", checklist: {} });
  const higher = await appStore.setProjectStatus(MAKER, project.id, "submitted", { shellRate: 9, challengeMultiplier: null });
  assert.equal(higher.shellRate, 9);
  assert.equal(higher.challengeMultiplier, 1.5);

  await decide(project.id, { stage: "t1", decision: "changes", noteToMaker: "and another", checklist: {} });
  await appStore.updateProject(MAKER, project.id, fields("tstrate-reship", { challengeSlug: null }));
  const dropped = await appStore.setProjectStatus(MAKER, project.id, "submitted", { shellRate: 5, challengeMultiplier: null });
  assert.equal(dropped.challengeMultiplier, null);
  assert.equal(dropped.shellRate, 9);
});

test("an update starts a new cycle at the current rate, only the new hours use it, and rejecting restores the balance", async () => {
  const project = await appStore.createProject(MAKER, fields("tstrate-update"));
  await appStore.setProjectStatus(MAKER, project.id, "submitted", { shellRate: 7 });
  await decide(project.id, t1);
  await decide(project.id, t2(5));
  const approved = await row(project.id);
  assert.equal(num(approved.approved_shells), 35);
  const before = (await appStore.balance(MAKER)).approved;

  const update = await appStore.shipUpdate(MAKER, project.id, "more features", { shellRate: 5 });
  assert.equal(update.shellRate, 5);
  assert.equal(update.baselineShells, 35);
  assert.equal(update.approvedShells, 35);
  assert.equal((await appStore.balance(MAKER)).approved, before);

  await decide(project.id, t1);
  const done = await decide(project.id, t2(2));
  assert.equal(done.approvedShells, 10);
  const grown = await row(project.id);
  assert.equal(num(grown.approved_hours), 7);
  assert.equal(num(grown.approved_shells), 45);
  assert.equal(done.balance.approved, before + 10);

  const second = await appStore.shipUpdate(MAKER, project.id, "even more", { shellRate: 6 });
  assert.equal(second.baselineShells, 45);
  assert.equal(second.shellRate, 6);
  const rejected = await decide(project.id, { stage: "t1", decision: "rejected", noteToMaker: "not enough new work", checklist: {} });
  assert.equal(rejected.project.status, "approved");
  const restored = await row(project.id);
  assert.equal(num(restored.approved_shells), 45);
  assert.equal(num(restored.approved_hours), 7);
  assert.equal(restored.is_update, false);
  assert.equal(rejected.balance.approved, before + 10);
});

test("the challenge bonus is paid in shells at the project's locked rate", async () => {
  const day = 86_400_000;
  await createChallenge(ADMIN, { slug: SLUG, title: "Launch week", description: "d", multiplier: 1.5, startsAt: new Date(Date.now() - day).toISOString(), endsAt: new Date(Date.now() + day).toISOString() });
  const project = await appStore.createProject(MAKER, fields("tstrate-bonus", { challengeSlug: SLUG }));
  await appStore.setProjectStatus(MAKER, project.id, "submitted", { shellRate: 7, challengeMultiplier: 1.5 });
  await setRates({ baseRate: 5, promoRate: null, promoStartsAt: null, promoEndsAt: null });
  await decide(project.id, t1);
  const done = await decide(project.id, t2(4, { challengeHours: 4 }));
  assert.equal(done.approvedShells, 28);
  assert.equal(done.balance.adjustments, 14);
  const bonus = (await db.query("SELECT amount FROM shell_adjustments WHERE slack_id = $1 AND kind = 'challenge' AND ref LIKE $2", [MAKER, `${project.id}:%`])).rows.map((r) => num(r.amount));
  assert.deepEqual(bonus, [14]);

  const reverted = await decide(project.id, { stage: "approved", decision: "reverted", internalNote: "test revert" });
  const after = await row(project.id);
  assert.equal(num(after.approved_shells), 0);
  assert.equal(reverted.balance.adjustments, 0);
});

test("rateAt follows the event window and validation speaks in shells", async () => {
  const now = Date.now();
  const rates = await setRates(eventRates(now));
  assert.equal(rateAt(rates, new Date(now)), 7);
  assert.equal(rateAt(rates, new Date(now + 2 * HOUR)), 5);
  await assert.rejects(() => setRates({ baseRate: 5.123 }), /shells per approved hour/);
  await assert.rejects(() => setRates({ baseRate: 5, promoRate: 7, promoStartsAt: new Date(now), promoEndsAt: new Date(now - HOUR) }), /event has to end after it starts/);
});

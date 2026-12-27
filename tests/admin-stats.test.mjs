import "./_db-guard.mjs";
import { ensureSchema } from "./_schema.mjs";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";

const PREFIX = "UFAKESTAT";
const MARK = "TESTSTATS";
const DAY = 86_400_000;
const day = (back) => new Date(Date.now() - back * DAY).toISOString().slice(0, 10);
const START = day(500);
const NEXT = day(499);
const END = day(498);
const EMPTY_FROM = day(520);
const EMPTY_TO = day(511);

await ensureSchema();
const { adminStore } = await import("../server/admin-store.mjs");
const { STATS_EXPORTS, STATS_SECTIONS, stats, statsCsv } = await import("../server/admin-stats.mjs");
const { analytics, referralOverview, referrerDetail } = await import("../server/admin-insights.mjs");
const { trafficReport } = await import("../server/admin-traffic.mjs");
const { aggregateTraffic, createReferralVisits, insertEvent, referrerHost, returnHosts } = await import("../server/traffic.mjs");
const { sourceName } = await import("../server/source-names.mjs");

const window = { range: "custom", from: START, to: END };
let db;

async function cleanup() {
  await db.query("DELETE FROM traffic_events WHERE visitor LIKE $1", [`${MARK}%`]);
  await db.query("DELETE FROM traffic_daily WHERE day <= $1::date", [END]);
  await db.query("DELETE FROM project_reviews WHERE project_id IN (SELECT id FROM projects WHERE slack_id LIKE $1)", [`${PREFIX}%`]);
  for (const [table, column] of [["projects", "slack_id"], ["hackatime_tokens", "slack_id"], ["referrals", "referred_slack_id"], ["orders", "slack_id"], ["rsvps", "slack_id"]]) {
    await db.query(`DELETE FROM ${table} WHERE ${column} LIKE $1`, [`${PREFIX}%`]);
  }
}

async function person(id, at, source) {
  await db.query(
    `INSERT INTO rsvps (slack_id, name, sub, at, name_source, name_rule, signup_utm_source, signup_utm_medium, signup_utm_campaign, signup_referrer, signup_with_ref)
     VALUES ($1, $2, 'x', $3, 'slack', 'display', $4, $5, $6, $7, $8)`,
    [`${PREFIX}${id}`, id.toLowerCase(), `${at}T10:00:00Z`, ...(source ?? [null, null, null, null, null])],
  );
}

const project = (id, status, hours = 0) =>
  db.query("INSERT INTO projects (slack_id, name, status, approved_hours, submitted_at, created_at) VALUES ($1, 'p', $2, $3, $4, $4)", [`${PREFIX}${id}`, status, hours, `${NEXT}T12:00:00Z`]);

const view = (visitor, at, extra = {}) => insertEvent({ at: new Date(at), kind: "view", name: "view", path: "/", device: "desktop", visitor: `${MARK}${visitor}`, ...extra });

before(async () => {
  db = await adminStore.db();
  await cleanup();
  await person("A", START, ["slack", "social", "launch", "app.slack.com", true]);
  await person("B", START, [null, null, null, "com.slack", false]);
  await person("C", NEXT, [null, null, null, null, false]);
  await person("D", NEXT, null);
  await person("E", NEXT, ["=cmd", null, null, null, false]);
  await project("A", "approved", 3);
  await project("B", "submitted");
  await db.query("INSERT INTO referrals (referred_slack_id, referrer_slack_id, at) VALUES ($1, $2, $3)", [`${PREFIX}A`, `${PREFIX}B`, `${START}T10:00:00Z`]);
  await view(1, `${START}T08:00:00Z`);
  await view(1, `${START}T08:01:00Z`, { refHost: "auth.hackclub.com" });
  await view(1, `${START}T08:02:00Z`, { utmSource: "slack", utmMedium: "social", utmCampaign: "launch" });
  await view(1, `${START}T08:03:00Z`, { refHost: "github.com" });
  await view(2, `${START}T09:00:00Z`, { refHost: "app.slack.com" });
  await view(3, `${NEXT}T09:00:00Z`, { refHost: "embassy.hackclub.com" });
  await view(4, `${NEXT}T09:30:00Z`, { utmSource: "embassy" });
  await view(5, `${NEXT}T09:40:00Z`, { refHost: "auth.hackclub.com" });
  await insertEvent({ at: new Date(`${NEXT}T09:00:00Z`), kind: "event", name: "referral_visit", path: "/", hasRef: true, visitor: `${MARK}3`, server: true });
  await insertEvent({ at: new Date(`${NEXT}T09:01:00Z`), kind: "event", name: "referral_visit", path: "/", hasRef: true, visitor: `${MARK}3`, server: true });
  await aggregateTraffic();
});

after(async () => {
  await cleanup();
  await aggregateTraffic();
  await db.end?.();
});

test("every visitor has one source a day, so sources add up to visitors", async () => {
  const [overview, sources] = await Promise.all([stats("overview", window), stats("sources", window)]);
  assert.equal(overview.numbers.find((n) => n.key === "visitors").value, 5);
  const by = Object.fromEntries(sources.groups.map((g) => [g.label, g]));
  assert.equal(sources.groups.reduce((sum, g) => sum + g.visitors, 0), 5);
  assert.equal(by.Slack.visitors, 2);
  assert.deepEqual(by.Slack.names, ["app.slack.com", "com.slack", "slack"]);
  assert.equal(by.embassy.visitors, 2);
  assert.equal(by["No source"].visitors, 1);
});

test("signups follow their source and old ones are never guessed", async () => {
  const { groups, links, signups, unrecorded } = await stats("sources", window);
  const by = Object.fromEntries(groups.map((g) => [g.label, g]));
  const pick = ({ signups, referred, created, shipped, approved }) => [signups, referred, created, shipped, approved];
  assert.deepEqual(pick(by.Slack), [2, 1, 2, 2, 1]);
  assert.deepEqual(pick(by["No source"]), [1, 0, 0, 0, 0]);
  assert.deepEqual(pick(by["Not recorded"]), [1, 0, 0, 0, 0]);
  assert.equal(signups, 5);
  assert.equal(unrecorded, 1);
  assert.equal(links.find((l) => l.source === "slack").signups, 1);
});

test("visits through a referral link are counted", async () => {
  const data = await stats("referrals", window);
  const by = Object.fromEntries(data.numbers.map((n) => [n.key, n.value]));
  assert.equal(by.visits, 2);
  assert.equal(by.joined, 1);
  assert.equal(by.active, 1);
  assert.equal(data.days.find((d) => d.at.startsWith(NEXT)).visits, 2);
  assert.equal(data.days.find((d) => d.at.startsWith(START)).visits, null);
  const { rows } = await db.query("SELECT views FROM traffic_daily WHERE metric = 'ref' AND key = 'present' AND day = $1::date", [NEXT]);
  assert.equal(rows[0].views, 2);
});

test("the referral visit counter skips bots, prefetches and opted-out browsers", () => {
  const seen = [];
  const visit = createReferralVisits({ sink: async (row) => void seen.push(row), limit: 2 });
  const from = (headers) => visit({ headers: { "user-agent": "Mozilla/5.0 Chrome/126.0", ...headers }, socket: { remoteAddress: "203.0.113.7" } });
  for (const headers of [{ dnt: "1" }, { "sec-gpc": "1" }, { "sec-purpose": "prefetch" }, { "user-agent": "Slackbot 1.0" }]) assert.equal(from(headers), false);
  assert.deepEqual([from({}), from({}), from({})], [true, true, false]);
  assert.equal(seen.length, 2);
  assert.equal(seen[0].hasRef, true);
  assert.ok(!JSON.stringify(seen).includes("203.0.113.7"));
});

test("both funnels list the steps in one order and the admin one counts accounts only", async () => {
  const [mine, people, traffic] = await Promise.all([stats("funnel", window), analytics("7d"), trafficReport({ range: "7d" })]);
  assert.deepEqual(mine.steps.map((s) => s.key), ["signed_up", "hackatime", "created", "shipped", "approved", "ordered"]);
  assert.deepEqual(mine.steps.map((s) => s.value), [5, 0, 2, 2, 1, 0]);
  const shared = people.funnel.map((s) => s.key);
  assert.deepEqual(shared, traffic.funnel.map((s) => s.key).filter((key) => shared.includes(key)));
  for (const step of mine.steps) assert.ok(step.value <= mine.steps[0].value);
  assert.deepEqual(traffic.funnel.slice(0, 3).map((s) => s.counts), ["visitors per day", "visitors per day", "accounts"]);
});

test("a period with nothing in it answers zeros, and nothing before it is not a comparison", async () => {
  const quiet = { range: "custom", from: EMPTY_FROM, to: EMPTY_TO };
  for (const section of STATS_SECTIONS) assert.ok(await stats(section, quiet), section);
  const overview = await stats("overview", quiet);
  assert.ok(overview.numbers.every((n) => n.value === 0 && n.previous === null));
  assert.equal(overview.days.length, 10);
  assert.ok(overview.days.every((d) => d.visitors === null));
  const sources = await stats("sources", quiet);
  assert.deepEqual([sources.groups, sources.links, sources.sites], [[], [], []]);
  const all = await stats("overview", { range: "all" });
  assert.equal(all.period.prev, null);
});

test("24 hours is a rolling day by the hour", async () => {
  const { period, days } = await stats("overview", { range: "24h" });
  assert.equal(period.hourly, true);
  assert.equal(days.length, 24);
  assert.equal(Date.parse(period.from) - Date.parse(period.prev.from), DAY);
  assert.equal(Date.parse(period.to) - Date.parse(period.prev.to), DAY);
});

test("exports guard against formulas", async () => {
  for (const table of STATS_EXPORTS) assert.match(await statsCsv(table, window), /^[a-z_,]+\r\n/, table);
  const csv = await statsCsv("links", window);
  assert.match(csv, /^'=cmd,/m);
  assert.doesNotMatch(csv, /^=/m);
  await assert.rejects(statsCsv("constructor", window), /unknown table/);
  assert.throws(() => stats("__proto__", window), /unknown section/);
});

test("a reverted approval, an update in review and an old referral are counted for what they are", async () => {
  const { rows } = await db.query("SELECT id FROM projects WHERE slack_id = $1", [`${PREFIX}A`]);
  const review = (stage, decision, at) =>
    db.query("INSERT INTO project_reviews (project_id, stage, reviewer_slack_id, decision, approved_hours, technical_notes, note_to_maker, internal_note, created_at) VALUES ($1, $2, 'UFAKESTATR', $3, 3, 'notes', 'note', 'note', $4)", [rows[0].id, stage, decision, `${at}T15:00:00Z`]);
  await person("F", END, null);
  await db.query("INSERT INTO referrals (referred_slack_id, referrer_slack_id, at) VALUES ($1, $2, $3)", [`${PREFIX}F`, `${PREFIX}B`, `${END}T10:00:00Z`]);
  await db.query("UPDATE projects SET status = 'submitted', is_update = true WHERE id = $1", [rows[0].id]);
  await review("t2", "approved", START);
  const approved = async (to) => (await stats("overview", { range: "custom", from: START, to })).numbers.find((n) => n.key === "approved").value;
  assert.equal(await approved(NEXT), 1);
  await review("t2", "reverted", NEXT);
  assert.equal(await approved(START), 0);
  const narrow = { range: "custom", from: END, to: END };
  const { groups } = await stats("sources", narrow);
  assert.deepEqual([groups[0].label, groups[0].signups, groups[0].referred], ["Not recorded", 1, 1]);
  const funnel = await stats("funnel", { range: "custom", from: START, to: START });
  assert.equal(funnel.steps.find((s) => s.key === "approved").value, 1);
  assert.ok(funnel.steps.slice(1).every((s) => s.previous === null));
  await db.query("DELETE FROM referrals WHERE referred_slack_id = $1", [`${PREFIX}F`]);
  await db.query("UPDATE projects SET status = 'approved', is_update = false WHERE id = $1", [rows[0].id]);
});

test("a range older than what is kept still has a day in it", async () => {
  const { period, days } = await stats("overview", { range: "custom", from: "2020-01-01", to: "2020-02-01" });
  assert.equal(days.length, 1);
  assert.ok(period.from < period.to);
});

test("a referrer opens to people with their real progress", async () => {
  const { referred } = await referrerDetail(`${PREFIX}B`);
  assert.equal(referred.length, 1);
  assert.equal(referred[0].furthest, "approved");
  assert.equal(referred[0].active, true);
  const found = await referralOverview({ q: `${PREFIX}b`.toLowerCase() });
  assert.equal(found.leaders[0].referrals, 1);
});

test("coming back from login is not a referrer, and one source keeps one name", () => {
  assert.equal(referrerHost("https://auth.hackclub.com/oauth/authorize?x=1", returnHosts()), null);
  const names = (list) => [...new Set(list.map((name) => sourceName(name).key))];
  assert.equal(names(["slack", "app.slack.com", "com.slack", "hackclub.slack.com"]).length, 1);
  assert.equal(names(["embassy", "embassy.hackclub.com"]).length, 1);
  assert.equal(names(["google.com", "google.co.uk", "com.google.android.googlequicksearchbox"]).length, 1);
  assert.equal(names(["slack.com.evil.example", "slack"]).length, 2);
  assert.equal(sourceName("constructor").label, "constructor");
});

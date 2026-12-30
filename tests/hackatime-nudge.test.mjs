import "./_db-guard.mjs";
import { ensureSchema } from "./_schema.mjs";
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";

const PREFIX = "U0NUDGET";
const id = (name) => `${PREFIX}${name}`;
const OWNER = id("OWNER");
const ENV_BANNED = id("ENVBAN");
process.env.SLACK_BOT_TOKEN = "xoxb-test";
process.env.ADMIN_SLACK_IDS = OWNER;
process.env.BANNED_SLACK_IDS = ENV_BANNED;

const { markNudgeOpened, nudgeMessage, nudgeStats, sendNudges, waitingCount } = await import("../server/hackatime-nudge.mjs");
const { optoutLink, setOptout } = await import("../server/campaign-optout.mjs");
const { rsvpStore } = await import("../server/rsvp-store.mjs");

let pool;
let slack;
let posted;
let answer;

const clear = async () => {
  for (const table of ["hackatime_tokens", "projects", "roles", "bans", "rsvps"]) await pool.query(`DELETE FROM ${table} WHERE slack_id LIKE $1`, [`${PREFIX}%`]);
  await pool.query("DELETE FROM campaign_optouts WHERE slack_id LIKE $1", [`${PREFIX}%`]);
  await pool.query("DELETE FROM hackatime_nudges WHERE slack_id LIKE $1", [`${PREFIX}%`]);
};
const signUp = (slackId, age = "3 days") => pool.query("INSERT INTO rsvps (slack_id, name, sub, at) VALUES ($1, 'x', $1, now() - $2::interval)", [slackId, age]);
const send = (limit = 50) => sendNudges({ messageFor: () => ({ text: "hello", blocks: [] }), limit, delayMs: 0, pauseMs: 0 });
const recorded = async () => Object.fromEntries((await pool.query("SELECT slack_id, status FROM hackatime_nudges WHERE slack_id LIKE $1", [`${PREFIX}%`])).rows.map((r) => [r.slack_id, r.status]));

before(async () => {
  await ensureSchema();
  slack = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      const body = JSON.parse(raw);
      const reply = answer(body.channel);
      if (reply.ok) posted.push(body.channel);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(reply));
    });
  });
  await new Promise((resolve) => slack.listen(0, "127.0.0.1", resolve));
  process.env.SLACK_API_URL = `http://127.0.0.1:${slack.address().port}`;
  pool = await rsvpStore.db();
  await waitingCount();
  await clear();
  assert.equal(await waitingCount(), 0, "run this on a database without real signups");
});

beforeEach(async () => {
  await clear();
  posted = [];
  answer = () => ({ ok: true });
});

after(async () => {
  await clear();
  slack.close();
  await pool.end();
});

test("only people who signed up a day ago and never started are messaged", async () => {
  for (const name of ["QUIET", "OPTOUT", "NEW", "LINKED", "MAKER", "STAFF", "BANNED"]) await signUp(id(name), name === "NEW" ? "2 hours" : "3 days");
  await setOptout(id("OPTOUT"), true);
  await signUp(OWNER);
  await signUp(ENV_BANNED);
  await pool.query("INSERT INTO hackatime_tokens (slack_id, access_token) VALUES ($1, 'x')", [id("LINKED")]);
  await pool.query("INSERT INTO projects (slack_id, name) VALUES ($1, 'x')", [id("MAKER")]);
  await pool.query("INSERT INTO roles (slack_id, role, granted_by) VALUES ($1, 'reviewer', 'x')", [id("STAFF")]);
  await pool.query("INSERT INTO bans (slack_id, reason, banned_by) VALUES ($1, 'x', 'x')", [id("BANNED")]);
  assert.equal(await waitingCount(), 1);
  assert.deepEqual(await send(), { sent: 1, failed: 0, stopped: null });
  assert.deepEqual(posted, [id("QUIET")]);
});

test("nobody is messaged twice, also when two runs overlap", async () => {
  for (let i = 0; i < 6; i += 1) await signUp(id(`A${i}`));
  await Promise.all([send(), send()]);
  await send();
  assert.equal(posted.length, 6);
  assert.equal(new Set(posted).size, 6);
});

test("the limit holds and the next run carries on", async () => {
  for (let i = 0; i < 5; i += 1) await signUp(id(`B${i}`));
  assert.equal((await send(2)).sent, 2);
  assert.equal(await waitingCount(), 3);
  assert.equal((await send()).sent, 3);
});

test("a rate limit pauses, and stops the run when it does not clear", async () => {
  await signUp(id("C1"));
  let refusals = 2;
  answer = () => (refusals-- > 0 ? { ok: false, error: "ratelimited" } : { ok: true });
  assert.deepEqual(await send(), { sent: 1, failed: 0, stopped: null });
  await clear();
  await signUp(id("C1"));
  answer = () => ({ ok: false, error: "ratelimited" });
  assert.equal((await send()).stopped, "chat.postMessage: ratelimited");
  assert.deepEqual(await recorded(), {});
  assert.equal(await waitingCount(), 1);
});

test("one closed account is skipped, ten failures in a row stop the run", async () => {
  for (let i = 0; i < 13; i += 1) await signUp(id(`D${i}`), `${i + 2} days`);
  answer = (user) => (user === id("D0") ? { ok: false, error: "user_disabled" } : { ok: true });
  assert.deepEqual(await send(2), { sent: 1, failed: 1, stopped: null });
  assert.equal((await recorded())[id("D0")], "failed");
  answer = () => ({ ok: false, error: "invalid_auth" });
  assert.deepEqual(await send(), { sent: 0, failed: 10, stopped: "chat.postMessage: invalid_auth" });
});

test("the totals count only what people did after their message", async () => {
  for (const name of ["E1", "E2", "E3"]) await signUp(id(name));
  await markNudgeOpened(id("E1"));
  await send();
  assert.equal((await nudgeStats()).opened, 0);
  await markNudgeOpened(id("E1"));
  await pool.query("INSERT INTO hackatime_tokens (slack_id, access_token) VALUES ($1, 'x')", [id("E1")]);
  await pool.query("INSERT INTO projects (slack_id, name, status, submitted_at) VALUES ($1, 'x', 'submitted', now())", [id("E1")]);
  await pool.query("INSERT INTO projects (slack_id, name, created_at) VALUES ($1, 'x', now() - interval '1 day')", [id("E2")]);
  await setOptout(id("E3"), true);
  const { startedAt, ...totals } = await nudgeStats();
  assert.ok(startedAt instanceof Date);
  assert.deepEqual(totals, { sent: 3, failed: 0, opened: 1, linked: 1, started: 1, shipped: 1, unsubscribed: 1 });
});

test("the message links to the connect page and the help channel", () => {
  const { text, blocks } = nudgeMessage({ appUrl: "https://tty.example/", channel: "C123", slackId: id("QUIET") });
  const urls = blocks.find((block) => block.type === "actions").elements.map((element) => element.url);
  assert.ok(text.length > 0);
  assert.deepEqual(urls, ["https://tty.example/api/hackatime/connect", "https://tty.example/guides/ideas"]);
  assert.match(JSON.stringify(blocks), /<#C123>/);
  assert.ok(JSON.stringify(blocks).includes(optoutLink("https://tty.example", id("QUIET"))));
});

import "./_db-guard.mjs";
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";

delete process.env.NODE_ENV;
process.env.SESSION_SECRET = "x".repeat(40);
process.env.HACKATIME_CLIENT_ID = "client";
process.env.HACKATIME_CLIENT_SECRET = "secret";
delete process.env.IDENTITY_ENCRYPTION_KEY;
delete process.env.HACKATIME_TOKEN_KEY;

const { connectHackatime } = await import("../server/hackatime.mjs");
const { hackatimeStore } = await import("../server/hackatime-store.mjs");
const { identityStore } = await import("../server/identity-store.mjs");
const { rsvpStore } = await import("../server/rsvp-store.mjs");

const MAKER = "UFAKEHCN001";
const UNKNOWN = "UFAKEHCN002";
const SECOND = "UFAKEHCN003";
let upstream;
let me;
let revoked;

const clear = async () => {
  const pool = await rsvpStore.db();
  await hackatimeStore.remove(MAKER);
  await hackatimeStore.remove(UNKNOWN);
  await hackatimeStore.remove(SECOND);
  await pool.query("DELETE FROM identities WHERE slack_id = ANY($1)", [[MAKER, UNKNOWN, SECOND]]);
};

before(async () => {
  upstream = createServer((req, res) => {
    const path = new URL(req.url, "http://x").pathname;
    if (path === "/oauth/revoke") revoked += 1;
    const body = path === "/oauth/token" ? { access_token: "token", expires_in: 3600 } : path === "/oauth/revoke" ? {} : me;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  process.env.HACKATIME_URL = `http://127.0.0.1:${upstream.address().port}`;
  await identityStore.db();
});

beforeEach(async () => {
  revoked = 0;
  await clear();
  await identityStore.save(MAKER, { email: "Maker@Example.com", firstName: "Maya" });
});

after(async () => {
  await clear();
  upstream.close();
  await (await rsvpStore.db()).end();
});

const connect = (slackId = MAKER) => connectHackatime(slackId, { code: "code", redirectUri: "http://localhost/callback" });
const refused = async (reason, slackId = MAKER) => {
  await assert.rejects(connect(slackId), (err) => err.reason === reason && err.status === 403);
  assert.equal(revoked, 1);
  assert.equal(await hackatimeStore.get(slackId), null);
};

test("the maker's own Slack ID connects", async () => {
  me = { id: 7, slack_id: MAKER, emails: [] };
  await connect();
  assert.equal(String((await hackatimeStore.get(MAKER)).hackatimeUserId), "7");
});

test("an account without a Slack ID connects when it holds the maker's Hack Club email", async () => {
  me = { id: 8, slack_id: null, emails: ["other@example.com", " maker@example.com"] };
  await connect();
  assert.equal(String((await hackatimeStore.get(MAKER)).hackatimeUserId), "8");
});

test("an account without a Slack ID and with other emails is refused", async () => {
  for (const emails of [["other@example.com"], [], undefined, [""], [null]]) {
    revoked = 0;
    me = { id: 9, slack_id: null, emails };
    await refused("no_slack");
  }
});

test("a maker with no stored email never matches an empty one", async () => {
  me = { id: 10, slack_id: null, emails: ["", null] };
  await refused("no_slack", UNKNOWN);
});

test("another Slack ID is refused even with the same email", async () => {
  me = { id: 11, slack_id: "UFAKEOTHER1", emails: ["maker@example.com"] };
  await refused("mismatch");
});

test("one Hackatime account never connects to two makers", async () => {
  await identityStore.save(SECOND, { email: "second@example.com" });
  me = { id: 12, slack_id: null, emails: ["maker@example.com", "second@example.com"] };
  await connect();
  await refused("taken", SECOND);
  me = { id: 12, slack_id: SECOND, emails: [] };
  revoked = 0;
  await refused("taken", SECOND);
  me = { id: 12, slack_id: null, emails: ["maker@example.com"] };
  await connect();
  assert.equal(String((await hackatimeStore.get(MAKER)).hackatimeUserId), "12");
});

test("two makers racing for one Hackatime account get one connection", async () => {
  await identityStore.save(SECOND, { email: "second@example.com" });
  me = { id: 13, slack_id: null, emails: ["maker@example.com", "second@example.com"] };
  const results = await Promise.allSettled([connect(), connect(SECOND)]);
  assert.deepEqual(results.map((result) => result.reason?.reason ?? "connected").sort(), ["connected", "taken"]);
  assert.equal(revoked, 1);
});

test("an account without a Slack ID or an account id is refused", async () => {
  me = { slack_id: null, emails: ["maker@example.com"] };
  await refused("no_slack");
});

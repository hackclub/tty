import "./_db-guard.mjs";
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { ensureSchema } from "./_schema.mjs";
import { identityStore } from "../server/identity-store.mjs";
import { mailingListConfig, syncMailingList } from "../server/mailing-list.mjs";
import { rsvpStore } from "../server/rsvp-store.mjs";

const PREFIX = "UFAKEMAIL";
const config = { apiKey: "key", baseId: "appTest", tableId: "tblTest", listId: "list1", on: true };
const ids = Array.from({ length: 12 }, (_, i) => `${PREFIX}${String(i).padStart(2, "0")}`);
const sync = () => syncMailingList(config, { only: ids });

let pool;
let server;
let requests;
let refuse;

const cleanup = async () => {
  for (const table of ["rsvps", "identities", "bans"]) await pool.query(`DELETE FROM ${table} WHERE slack_id LIKE '${PREFIX}%'`);
};
const pending = async () => (await pool.query("SELECT slack_id FROM rsvps WHERE slack_id = ANY($1) AND mailing_synced_at IS NULL ORDER BY 1", [ids])).rows.map((r) => r.slack_id);

async function signUp(slackId, email = `${slackId.toLowerCase()}@example.com`) {
  await rsvpStore.add({ slackId, name: "Fake", sub: slackId });
  if (email) await identityStore.save(slackId, { firstName: "Fake", email });
}

before(async () => {
  await ensureSchema();
  pool = await rsvpStore.db();
  server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const parsed = JSON.parse(body);
    requests.push({ method: req.method, url: req.url, body: parsed });
    const bad = parsed.records.some((r) => refuse.has(r.fields["Slack ID"]));
    res.writeHead(bad ? 422 : 200, { "content-type": "application/json" });
    res.end(JSON.stringify(bad ? { error: { type: "INVALID_VALUE_FOR_COLUMN" } } : { records: [] }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  process.env.AIRTABLE_API_URL = `http://127.0.0.1:${server.address().port}`;
});

beforeEach(async () => {
  requests = [];
  refuse = new Set();
  await cleanup();
});

after(async () => {
  delete process.env.AIRTABLE_API_URL;
  await cleanup();
  await new Promise((resolve) => server.close(resolve));
  await pool.end();
});

test("the sync is off until both IDs are set", async () => {
  const saved = { ...process.env };
  Object.assign(process.env, { UNIFIED_AIRTABLE_API_KEY: "key", UNIFIED_AIRTABLE_BASE_ID: "app1", SIGNUPS_TABLE_ID: "tbl1", LOOPS_LIST_ID: "" });
  try {
    assert.equal(mailingListConfig().on, false);
    assert.equal(await syncMailingList(mailingListConfig(), { only: ids }), 0);
    process.env.LOOPS_LIST_ID = "list1";
    assert.equal(mailingListConfig().on, true);
  } finally {
    for (const name of ["UNIFIED_AIRTABLE_API_KEY", "UNIFIED_AIRTABLE_BASE_ID", "SIGNUPS_TABLE_ID", "LOOPS_LIST_ID"]) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  }
  assert.equal(requests.length, 0);
});

test("signups are upserted by Slack ID in batches of ten, once", async () => {
  for (const id of ids) await signUp(id);
  assert.equal(await sync(), 12);
  assert.deepEqual(requests.map((r) => r.body.records.length), [10, 2]);
  const [{ method, url, body }] = requests;
  assert.equal(method, "PATCH");
  assert.equal(url, "/v0/appTest/tblTest");
  assert.deepEqual(body.performUpsert, { fieldsToMergeOn: ["Slack ID"] });
  const { "Loops - ttySignUpAt": at, ...fields } = body.records[0].fields;
  assert.deepEqual(fields, { "Slack ID": ids[0], "First Name": "Fake", Email: `${ids[0].toLowerCase()}@example.com`, "Loops List - TTY": "list1" });
  assert.ok(!Number.isNaN(Date.parse(at)));
  assert.equal(await sync(), 0);
  assert.equal(requests.length, 2);
});

test("banned makers and people without an email are left out", async () => {
  await signUp(ids[0]);
  await signUp(ids[1], "");
  await signUp(ids[2]);
  await pool.query("INSERT INTO bans (slack_id, reason, banned_by) VALUES ($1, 'test', 'UFAKEADMIN')", [ids[2]]);
  assert.equal(await sync(), 1);
  assert.deepEqual(await pending(), [ids[1], ids[2]]);
});

test("one refused row doesn't hold back the rest of its batch", async () => {
  for (const id of ids.slice(0, 3)) await signUp(id);
  refuse.add(ids[1]);
  assert.equal(await sync(), 2);
  assert.deepEqual(await pending(), [ids[1]]);
});

test("a second pod does nothing while the first is syncing", async () => {
  await signUp(ids[0]);
  const other = await pool.connect();
  try {
    await other.query("SELECT pg_advisory_lock(hashtext('tty-mailing-list'))");
    assert.equal(await sync(), 0);
  } finally {
    other.release(true);
  }
  assert.equal(requests.length, 0);
});

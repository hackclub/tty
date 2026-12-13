import "./_db-guard.mjs";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { NAME_RULE, PLACEHOLDER_NAME, isCurrentSlackName, resetOldNames, rsvpStore } from "../server/rsvp-store.mjs";

const OLD_SCHEMA = `CREATE TEMP TABLE rsvps (
  slack_id text PRIMARY KEY,
  name text NOT NULL,
  sub text NOT NULL,
  at timestamptz NOT NULL DEFAULT now(),
  name_source text,
  name_checked_at timestamptz,
  name_attempted_at timestamptz
)`;

let pool;

const cleanup = () => pool.query("DELETE FROM rsvps WHERE slack_id LIKE 'UFAKEFIXB%'");

before(async () => {
  pool = await rsvpStore.db();
  await cleanup();
});

after(async () => {
  await cleanup();
  await pool.end();
});

async function withOldTable(run) {
  const client = await pool.connect();
  try {
    await client.query(OLD_SCHEMA);
    await run(client);
  } finally {
    await client.query("DROP TABLE IF EXISTS pg_temp.rsvps").catch(() => {});
    client.release(true);
  }
}

const rowsOf = async (client) => (await client.query("SELECT slack_id, name, name_source, name_rule, name_checked_at, name_attempted_at FROM rsvps ORDER BY slack_id")).rows;

test("the name reset clears every name stored under the old rules once, and leaves seeded rows alone", async () => {
  await withOldTable(async (client) => {
    await client.query(
      `INSERT INTO rsvps (slack_id, name, sub, name_source, name_checked_at, name_attempted_at) VALUES
        ('U0LEGACY1', 'Jane Q Legalname', 'a', NULL, NULL, now()),
        ('U0REALNM1', 'Ada Lovelace', 'b', 'slack', now(), now()),
        ('U0PLACEH1', 'Hack Clubber', 'c', 'placeholder', NULL, now()),
        ('UFAKEFIXBSEED', 'Seeded Name', 'd', NULL, NULL, NULL)`,
    );
    assert.equal(await resetOldNames(client), 3);
    const rows = await rowsOf(client);
    for (const row of rows.filter((r) => !r.slack_id.startsWith("UFAKE"))) {
      assert.equal(row.name, PLACEHOLDER_NAME);
      assert.equal(row.name_source, "placeholder");
      assert.equal(row.name_rule, NAME_RULE);
      assert.equal(row.name_checked_at, null);
      assert.equal(row.name_attempted_at, null);
    }
    const seeded = rows.find((r) => r.slack_id === "UFAKEFIXBSEED");
    assert.equal(seeded.name, "Seeded Name");
    assert.equal(seeded.name_rule, null);

    await client.query("UPDATE rsvps SET name = 'ada', name_source = 'slack', name_checked_at = now() WHERE slack_id = 'U0REALNM1'");
    await client.query("INSERT INTO rsvps (slack_id, name, sub, name_source, name_rule) VALUES ('U0NEWROW1', 'bo', 'e', 'slack', $1)", [NAME_RULE]);
    assert.equal(await resetOldNames(client), 0);
    const names = Object.fromEntries((await rowsOf(client)).map((r) => [r.slack_id, r.name]));
    assert.equal(names.U0REALNM1, "ada");
    assert.equal(names.U0NEWROW1, "bo");
    assert.equal(names.UFAKEFIXBSEED, "Seeded Name");

    await client.query("INSERT INTO rsvps (slack_id, name, sub, name_source) VALUES ('U0OLDCODE', 'Ada Lovelace', 'f', 'slack')");
    assert.equal(await resetOldNames(client), 1);
    assert.equal((await client.query("SELECT name FROM rsvps WHERE slack_id = 'U0OLDCODE'")).rows[0].name, PLACEHOLDER_NAME);
  });
});

test("a dropped idle database connection does not crash the process", () => {
  assert.doesNotThrow(() => pool.emit("error", new Error("idle client dropped")));
});

test("signups and refreshed names are stored under the current rule", async () => {
  const { created } = await rsvpStore.add({ slackId: "UFAKEFIXBA", name: "fix a", sub: "fix", nameSource: "slack" });
  assert.equal(created, true);
  const added = await rsvpStore.get("UFAKEFIXBA");
  assert.equal(added.nameRule, NAME_RULE);
  assert.equal(isCurrentSlackName(added), true);

  await rsvpStore.setSlackName("UFAKEFIXBA", PLACEHOLDER_NAME, "placeholder");
  const cleared = await rsvpStore.get("UFAKEFIXBA");
  assert.equal(cleared.name, PLACEHOLDER_NAME);
  assert.equal(cleared.nameSource, "placeholder");
  assert.equal(isCurrentSlackName(cleared), false);

  await rsvpStore.setSlackName("UFAKEFIXBA", "fix a again");
  await pool.query("INSERT INTO rsvps (slack_id, name, sub, name_source) VALUES ('UFAKEFIXBB', 'Ada Lovelace', 'fix', 'slack')");
  assert.equal(isCurrentSlackName(await rsvpStore.get("UFAKEFIXBB")), false);
  const current = Object.fromEntries((await rsvpStore.currentNames()).filter((r) => r.slackId.startsWith("UFAKEFIXB")).map((r) => [r.slackId, r.name]));
  assert.deepEqual(current, { UFAKEFIXBA: "fix a again" });
});

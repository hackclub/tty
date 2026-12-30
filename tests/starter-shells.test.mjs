import "./_db-guard.mjs";
import { ensureSchema } from "./_schema.mjs";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";

const MAKER = "UFAKERWD01";
const BANNED = "UFAKERWD02";
process.env.BANNED_SLACK_IDS = BANNED;

const { STARTER_SHELLS, rewardStarter, starterPending } = await import("../server/starter-shells.mjs");
const { MIN_SHIP_HOURS, shipHoursProblem } = await import("../server/app-api.mjs");
const { appStore } = await import("../server/app-store.mjs");

let pool;
const clear = async () => {
  for (const table of ["shell_adjustments", "projects", "hackatime_tokens"]) await pool.query(`DELETE FROM ${table} WHERE slack_id = ANY($1)`, [[MAKER, BANNED]]);
};
const link = (slackId) => pool.query("INSERT INTO hackatime_tokens (slack_id, access_token) VALUES ($1, 'x')", [slackId]);
const make = (slackId) => pool.query("INSERT INTO projects (slack_id, name) VALUES ($1, 'x')", [slackId]);

before(async () => {
  await ensureSchema();
  pool = await appStore.db();
  await clear();
});

after(async () => {
  await clear();
  await pool.end();
});

test("Hackatime and a project together pay the starter shells, once", async () => {
  await link(MAKER);
  assert.equal(await rewardStarter(MAKER), false);
  assert.equal(await starterPending(MAKER), true);
  await make(MAKER);
  const first = await Promise.all([rewardStarter(MAKER), rewardStarter(MAKER), rewardStarter(MAKER)]);
  assert.equal(first.filter(Boolean).length, 1);
  assert.equal(await rewardStarter(MAKER), false);
  assert.equal((await appStore.balance(MAKER)).available, STARTER_SHELLS);
  await pool.query("DELETE FROM projects WHERE slack_id = $1", [MAKER]);
  assert.equal(await starterPending(MAKER), false);
});

test("a project without Hackatime, or a banned person, gets nothing", async () => {
  await make(BANNED);
  assert.equal(await rewardStarter(BANNED), false);
  await link(BANNED);
  assert.equal(await rewardStarter(BANNED), false);
  assert.equal((await appStore.balance(BANNED)).available, 0);
});

test("a first ship needs two tracked hours", () => {
  assert.equal(MIN_SHIP_HOURS, 2);
  assert.match(shipHoursProblem(0), /you have 0 so far/);
  assert.match(shipHoursProblem(2 * 3600 - 1), /you have 1\.9 so far/);
  assert.equal(shipHoursProblem(2 * 3600), null);
});

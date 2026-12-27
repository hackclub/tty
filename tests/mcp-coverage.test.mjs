import "./_db-guard.mjs";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";

for (const file of [".env.local", ".env"]) if (existsSync(file)) process.loadEnvFile(file);
for (const key of ["SLACK_BOT_TOKEN", "SLACK_APP_TOKEN", "HACKATIME_CLIENT_ID", "HACKATIME_CLIENT_SECRET", "UNIFIED_AIRTABLE_API_KEY"]) delete process.env[key];
process.env.SLACK_SYNC = "off";
delete process.env.NODE_ENV;

const { allTools } = await import("../server/mcp/server.mjs");
const { adminStore } = await import("../server/admin-store.mjs");
const { TRAFFIC_TABLES } = await import("../server/admin-traffic.mjs");

const ADMIN = { slackId: "UFAKETMCADM", name: "Test Admin", role: "admin" };
const MAKER = "UFAKETMC001";
const byName = new Map(allTools.map((tool) => [tool.name, tool]));

const EXPECTED_TOOLS = [
  "whoami",
  "get_overview",
  "get_analytics",
  "traffic_summary",
  "funnel",
  "traffic_table",
  "signup_sources",
  "shell_liability",
  "list_signups",
  "export_signups",
  "get_referrals",
  "export_referrals",
  "get_referral_reward",
  "set_referral_reward",
  "get_shop_rates",
  "set_shop_rates",
  "list_projects",
  "list_review_queue",
  "get_review",
  "get_review_evidence",
  "refresh_review_evidence",
  "claim_review",
  "claim_next_review",
  "decide_t1_review",
  "decide_t2_review",
  "decide_revert_approval",
  "list_orders",
  "get_order",
  "decide_order",
  "set_order_fulfilment_note",
  "get_order_fulfilment_note",
  "get_order_fulfilment",
  "search_users",
  "get_user",
  "adjust_shells",
  "list_shell_adjustments",
  "ban_user",
  "list_bans",
  "unban_user",
  "flag_user",
  "list_user_flags",
  "clear_user_flag",
  "get_activity_log",
  "get_system_status",
  "list_team",
  "grant_role",
  "revoke_role",
  "list_unified_pushes",
  "retry_unified_push",
  "list_challenges",
  "create_challenge",
  "update_challenge",
  "list_prizes",
  "get_prize",
  "create_prize",
  "update_prize",
  "archive_prize",
  "set_prize_regions",
  "set_region_prices",
  "reorder_prizes",
  "upload_prize_image",
  "set_prize_image",
  "list_mcp_tokens",
  "revoke_mcp_token",
];

let db;

async function cleanup() {
  await db.query("DELETE FROM admin_log WHERE actor_slack_id LIKE 'UFAKETMC%' OR user_slack_id LIKE 'UFAKETMC%'");
  await db.query("DELETE FROM rsvps WHERE slack_id LIKE 'UFAKETMC%'");
}

before(async () => {
  db = await adminStore.db();
  await cleanup();
  await db.query("INSERT INTO rsvps (slack_id, name, sub, at) VALUES ($1, 'UFAKETMC maker', 'x', now())", [MAKER]);
});

after(async () => {
  await cleanup();
  await db.end?.();
});

test("every admin function has its tool registered with unique names", () => {
  assert.equal(byName.size, allTools.length);
  for (const name of EXPECTED_TOOLS) assert.ok(byName.has(name), `${name} is missing`);
});

test("write tools are marked as writes and read tools are not", () => {
  for (const name of ["export_signups", "export_referrals", "traffic_table"]) assert.equal(byName.get(name).write, false);
  assert.equal(byName.get("traffic_table").minRole, "admin");
});

test("traffic_table returns rows as objects for every table", async () => {
  for (const table of TRAFFIC_TABLES) {
    const out = await byName.get("traffic_table").run(ADMIN, { table, range: "7d" }, {});
    assert.equal(out.table, table);
    assert.ok(Array.isArray(out.columns));
    for (const row of out.rows) assert.deepEqual(Object.keys(row), out.columns);
  }
});

test("export_signups returns filtered rows without identity data and logs the export", async () => {
  const out = await byName.get("export_signups").run(ADMIN, { q: "UFAKETMC maker", sort: "joined", dir: "desc" }, {});
  assert.equal(out.rows.length, 1);
  assert.equal(out.rows[0].slack_id, MAKER);
  assert.ok(!out.columns.some((name) => /email|phone|address|birthday/.test(name)));
  const { rows } = await db.query("SELECT 1 FROM admin_log WHERE actor_slack_id = $1 AND action = 'signups.export'", [ADMIN.slackId]);
  assert.equal(rows.length, 1);
});

test("export_referrals returns rows as objects", async () => {
  const out = await byName.get("export_referrals").run(ADMIN, {}, {});
  assert.ok(out.columns.includes("shells_earned_passive"));
  for (const row of out.rows) assert.deepEqual(Object.keys(row), out.columns);
});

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

const ROUTE_TOOLS = {
  "/api/admin/me": ["whoami"],
  "/api/admin/overview": ["get_overview"],
  "/api/admin/analytics": ["get_analytics"],
  "/api/admin/traffic": ["traffic_summary", "funnel"],
  "/api/admin/traffic.csv": ["traffic_table"],
  "/api/admin/liability": ["shell_liability"],
  "/api/admin/signups": ["list_signups"],
  "/api/admin/signups.csv": ["export_signups"],
  "/api/admin/referrals": ["get_referrals"],
  "/api/admin/referrals.csv": ["export_referrals"],
  "/api/admin/referral-reward": ["get_referral_reward", "set_referral_reward"],
  "/api/admin/shop-settings": ["get_shop_rates", "set_shop_rates"],
  "/api/admin/projects": ["list_projects"],
  "/api/admin/reviews": ["list_review_queue"],
  "/api/admin/review": ["get_review"],
  "/api/admin/review/evidence": ["get_review_evidence", "refresh_review_evidence"],
  "/api/admin/review/claim": ["claim_review"],
  "/api/admin/review/claim-next": ["claim_next_review"],
  "/api/admin/review/decision": ["decide_t1_review", "decide_t2_review", "decide_revert_approval"],
  "/api/admin/orders": ["list_orders", "get_order"],
  "/api/admin/orders/decide": ["decide_order"],
  "/api/admin/orders/fulfilment": ["set_order_fulfilment_note", "get_order_fulfilment_note"],
  "/api/admin/fulfilment": ["get_order_fulfilment"],
  "/api/admin/users": ["search_users", "get_user"],
  "/api/admin/users/adjust": ["adjust_shells", "list_shell_adjustments"],
  "/api/admin/users/ban": ["ban_user", "list_bans"],
  "/api/admin/users/unban": ["unban_user"],
  "/api/admin/users/flag": ["flag_user", "list_user_flags"],
  "/api/admin/users/unflag": ["clear_user_flag"],
  "/api/admin/activity": ["get_activity_log"],
  "/api/admin/system": ["get_system_status"],
  "/api/admin/team": ["list_team", "grant_role"],
  "/api/admin/team/remove": ["revoke_role"],
  "/api/admin/unified": ["list_unified_pushes"],
  "/api/admin/unified/retry": ["retry_unified_push"],
  "/api/admin/challenges": ["list_challenges", "create_challenge", "update_challenge"],
  "/api/admin/prizes": ["list_prizes", "get_prize", "create_prize", "update_prize"],
  "/api/admin/prizes/archive": ["archive_prize"],
  "/api/admin/prizes/regions": ["set_prize_regions", "set_region_prices"],
  "/api/admin/prizes/reorder": ["reorder_prizes"],
  "/api/admin/prizes/image": ["upload_prize_image", "set_prize_image"],
  "/api/mcp/tokens": ["list_mcp_tokens"],
  "/api/mcp/tokens/revoke": ["revoke_mcp_token"],
};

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

test("every admin route has its tools registered with unique names", () => {
  assert.equal(byName.size, allTools.length);
  for (const [route, names] of Object.entries(ROUTE_TOOLS)) for (const name of names) assert.ok(byName.has(name), `${route} needs ${name}`);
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

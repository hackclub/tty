import { adminStore } from "../../admin-store.mjs";
import { text } from "../fields.mjs";
import { activityEntry, pageBody } from "../shape.mjs";

export const meta = { activity: { actionOrder: ["list"] } };

async function list(ctx) {
  const params = [];
  const where = [];
  for (const [column, value] of [["l.target", ctx.query.target], ["l.actor_slack_id", ctx.query.actor], ["l.action", ctx.query.action]]) {
    if (value) {
      params.push(value);
      where.push(`${column} = $${params.length}`);
    }
  }
  params.push(ctx.page.limit, ctx.page.offset);
  const { rows } = await (await adminStore.db()).query(
    `SELECT l.*, s.name AS user_name, a.name AS actor_display, count(*) OVER () AS total
     FROM admin_log l LEFT JOIN rsvps s ON s.slack_id = l.user_slack_id LEFT JOIN rsvps a ON a.slack_id = l.actor_slack_id
     ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY l.at DESC, l.id DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  const data = rows.map((r) =>
    activityEntry({
      id: String(r.id),
      actor: { slackId: r.actor_slack_id, name: r.actor_display },
      action: r.action,
      target: r.target,
      user: r.user_slack_id ? { slackId: r.user_slack_id, name: r.user_name } : null,
      details: r.details,
      at: r.at,
    }),
  );
  return pageBody(data, { ...ctx.page, total: rows[0] ? Number(rows[0].total) : ctx.page.offset === 0 ? 0 : null });
}

export default [
  {
    method: "GET",
    pattern: "/activity",
    module: "activity",
    action: "list",
    list: true,
    query: { target: text({ max: 100, required: false }), actor: text({ max: 100, required: false }), action: text({ max: 100, required: false }) },
    handler: list,
  },
];

import { adminStore } from "../../admin-store.mjs";
import { pageBody, iso } from "../shape.mjs";

export const meta = { reconcile: { actionOrder: ["list"] } };

const DECIDED_WINDOW_DAYS = 14;
const DECIDED_LIMIT = 200;
const DECISIONS = { approved: "approved", rejected: "rejected", changes: "changes" };

async function list(ctx) {
  const db = await adminStore.db();
  const seeded = process.env.NODE_ENV === "production" ? "AND p.slack_id !~ '^UFAKE'" : "";
  const { rows } = await db.query(
    `WITH open AS (
       SELECT p.id, p.status, p.thesis_ship_id, p.thesis_phase, p.thesis_sequence, p.updated_at
       FROM projects p JOIN thesis_ships t ON t.project_id = p.id
       WHERE p.status = 'submitted' AND t.status = 'sent' ${seeded}
     ), decided AS (
       SELECT p.id, p.status, p.thesis_ship_id, p.thesis_phase, p.thesis_sequence, p.updated_at
       FROM projects p
       WHERE p.status IN ('approved', 'rejected', 'changes') AND p.thesis_ship_id IS NOT NULL
         AND p.updated_at > now() - make_interval(days => $1) ${seeded}
       ORDER BY p.updated_at DESC, p.id DESC LIMIT $2
     ), joined AS (SELECT * FROM open UNION ALL SELECT * FROM decided)
     SELECT *, count(*) OVER () AS total FROM joined ORDER BY updated_at DESC, id DESC LIMIT $3 OFFSET $4`,
    [DECIDED_WINDOW_DAYS, DECIDED_LIMIT, ctx.page.limit, ctx.page.offset],
  );
  const data = rows.map((r) => ({
    ship_id: r.thesis_ship_id ?? null,
    external_id: String(r.id),
    status: r.status,
    phase: r.thesis_phase ?? null,
    decision: DECISIONS[r.status] ?? null,
    applied_sequence: r.thesis_ship_id ? r.thesis_sequence : null,
    updated_at: iso(r.updated_at),
  }));
  const total = rows[0] ? Number(rows[0].total) : ctx.page.offset === 0 ? 0 : null;
  return pageBody(data, { ...ctx.page, total });
}

export default [
  {
    method: "GET",
    pattern: "/submissions/reconcile",
    module: "reconcile",
    action: "list",
    list: true,
    anyRole: true,
    handler: list,
  },
];

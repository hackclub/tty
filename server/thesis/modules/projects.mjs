import { PROJECT_STATUSES, adminStore } from "../../admin-store.mjs";
import { choice, conflict, notFound, text } from "../fields.mjs";
import { listHoursHolds, releaseHoursHold } from "../hours-hold.mjs";
import { queueStageOf } from "../mode.mjs";
import { activityEntry, iso, pageBody, person, projectExtras, projectSummary, revertShortfall } from "../shape.mjs";

export const meta = { projects: { statuses: PROJECT_STATUSES, actionOrder: ["list", "get", "allow_reship", "hours_holds", "release_hours_hold"] } };

const idParam = (ctx) => {
  if (!/^[1-9]\d{0,17}$/.test(ctx.params.id)) throw notFound("No such project.");
  return ctx.params.id;
};

async function list(ctx) {
  const db = await adminStore.db();
  const items = [];
  let total = 0;
  for (let offset = ctx.page.offset; items.length < ctx.page.limit; offset += 50) {
    const found = await adminStore.listProjects({ status: ctx.query.status, q: ctx.query.q, offset });
    total = found.total;
    items.push(...found.projects);
    if (found.projects.length < 50) break;
  }
  const data = items.slice(0, ctx.page.limit);
  const extras = await projectExtras(db, data.map((p) => p.id));
  return pageBody(data.map((p) => projectSummary(p, extras.get(p.id))), { ...ctx.page, total });
}

const historyDetail = (parts) => parts.filter(Boolean).join(", ").slice(0, 400);

async function history(db, id) {
  const [reviews, log] = await Promise.all([
    db.query("SELECT stage, decision, approved_hours, tracked_hours, note_to_maker, internal_note, created_at FROM project_reviews WHERE project_id = $1 ORDER BY created_at DESC, id DESC LIMIT 100", [id]),
    db.query("SELECT action, details, at FROM admin_log WHERE target = $1 AND action NOT LIKE 'thesis.%' ORDER BY at DESC, id DESC LIMIT 100", [`project:${id}`]),
  ]);
  const entries = [
    ...reviews.rows.map((r) => ({
      at: iso(r.created_at),
      kind: `review.${r.stage}.${r.decision}`,
      detail: historyDetail([r.approved_hours !== null && `${Number(r.approved_hours)} approved hours`, r.tracked_hours !== null && `${Number(r.tracked_hours)} tracked hours`, r.note_to_maker && `maker note: ${r.note_to_maker}`, r.internal_note && `internal: ${r.internal_note}`]),
    })),
    ...log.rows.map((r) => ({
      at: iso(r.at),
      kind: r.action,
      detail: historyDetail(Object.entries(r.details ?? {}).filter(([, v]) => ["string", "number", "boolean"].includes(typeof v)).map(([k, v]) => `${k}: ${v}`)),
    })),
  ];
  return entries.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)).slice(0, 100);
}

async function detail(id) {
  const db = await adminStore.db();
  const { rows } = await db.query("SELECT p.*, s.name AS user_name FROM projects p LEFT JOIN rsvps s ON s.slack_id = p.slack_id WHERE p.id = $1", [id]);
  const r = rows[0];
  if (!r) throw notFound("No such project.");
  const extras = await projectExtras(db, [id]);
  const summary = projectSummary(
    {
      id: String(r.id),
      name: r.name,
      user: { slackId: r.slack_id, name: r.user_name },
      status: r.status,
      queueStage: r.status === "submitted" ? queueStageOf(r) : null,
      approvedHours: Math.round(Number(r.approved_hours) * 100) / 100,
      trackedHours: r.tracked_hours === null ? null : Number(r.tracked_hours),
      codeUrl: r.code_url,
      demoUrl: r.demo_url,
      screenshotUrl: r.screenshot_url,
      submittedAt: r.submitted_at,
      reviewedAt: r.reviewed_at,
      updatedAt: r.updated_at,
    },
    extras.get(id),
  );
  return {
    project: {
      ...summary,
      description: r.description ?? "",
      hackatime_projects: r.hackatime_projects ?? [],
      ai_usage: r.used_ai ? r.ai_usage ?? "" : "",
      history: await history(db, id),
      revert_shortfall: await revertShortfall(db, id),
    },
  };
}

export default [
  { method: "GET", pattern: "/projects", module: "projects", action: "list", list: true, query: { status: choice(PROJECT_STATUSES, { required: false }), q: text({ max: 100, required: false }) }, handler: list },
  {
    method: "GET",
    pattern: "/projects/hours-holds",
    module: "projects",
    action: "hours_holds",
    list: true,
    async handler(ctx) {
      const { holds, total } = await listHoursHolds({ limit: ctx.page.limit, offset: ctx.page.offset });
      return pageBody(
        holds.map((h) => ({ project_id: h.projectId, project_title: h.projectName, ship_id: h.shipId, sequence: h.sequence, approved_hours: h.approvedHours, cap_hours: h.cap, held_at: iso(h.heldAt) })),
        { ...ctx.page, total },
      );
    },
  },
  { method: "GET", pattern: "/projects/:id", module: "projects", action: "get", handler: (ctx) => detail(idParam(ctx)) },
  {
    method: "POST",
    pattern: "/projects/:id/allow_reship",
    module: "projects",
    action: "allow_reship",
    body: { reason: text({ min: 3, max: 500 }) },
    async handler(ctx) {
      const id = idParam(ctx);
      const db = await adminStore.db();
      const extras = await projectExtras(db, [id]);
      if (extras.get(id)?.permanent) throw conflict("This project was rejected permanently and cannot be shipped again.");
      await adminStore.allowReship(ctx.actor, id);
      const owner = await db.query("SELECT slack_id FROM projects WHERE id = $1", [id]);
      ctx.audit = { target: `project:${id}`, user: owner.rows[0]?.slack_id ?? null, details: { reason: ctx.body.reason } };
      return detail(id);
    },
  },
  {
    method: "POST",
    pattern: "/projects/:id/release-hours-hold",
    module: "projects",
    action: "release_hours_hold",
    body: { reason: text({ min: 10, max: 500 }) },
    async handler(ctx) {
      const id = idParam(ctx);
      const result = await releaseHoursHold(ctx.actor, id, ctx.body.reason);
      ctx.audit = { target: `project:${id}`, details: { reason: ctx.body.reason, released: result.released } };
      return { project_id: result.projectId, released: result.released, holds: result.holds.map((h) => ({ ship_id: h.shipId, sequence: h.sequence })) };
    },
  },
];

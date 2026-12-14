import { StoreError } from "../app-store.mjs";
import { adminStore } from "../admin-store.mjs";
import { sanitize } from "../../src/lib/chat-shared.mjs";
import { writeLog } from "./review-effects.mjs";

const UNRELEASED = `
  SELECT h.id, h.target, h.at, h.user_slack_id, h.details
  FROM admin_log h
  WHERE h.action = 'review.t2.held_hours'
    AND NOT EXISTS (
      SELECT 1 FROM admin_log r
      WHERE r.action = 'review.t2.hours_released' AND r.target = h.target
        AND r.details::jsonb->>'shipId' IS NOT DISTINCT FROM h.details::jsonb->>'shipId'
        AND r.details::jsonb->>'sequence' IS NOT DISTINCT FROM h.details::jsonb->>'sequence'
    )`;

const keyOf = (value) => (value === null || value === undefined ? null : String(value));

export async function hoursReleaseFor(client, projectId, shipId, sequence) {
  const { rows } = await client.query(
    `SELECT details FROM admin_log WHERE action = 'review.t2.hours_released' AND target = $1
       AND details::jsonb->>'shipId' IS NOT DISTINCT FROM $2::text AND details::jsonb->>'sequence' IS NOT DISTINCT FROM $3::text
     ORDER BY id LIMIT 1`,
    [`project:${projectId}`, keyOf(shipId), keyOf(sequence)],
  );
  return rows[0] ? { reason: String(rows[0].details.reason ?? "") } : null;
}

export async function listHoursHolds({ limit = 100, offset = 0 } = {}) {
  const db = await adminStore.db();
  const { rows } = await db.query(
    `SELECT u.id, u.at, u.details, p.id AS project_id, p.name, p.slack_id
     FROM (${UNRELEASED}) u JOIN projects p ON 'project:' || p.id = u.target
     WHERE p.status = 'submitted'
     ORDER BY u.id DESC LIMIT $1 OFFSET $2`,
    [limit, offset],
  );
  const total = await db.query(`SELECT count(*)::int AS n, min(u.at) AS oldest FROM (${UNRELEASED}) u JOIN projects p ON 'project:' || p.id = u.target WHERE p.status = 'submitted'`);
  return {
    total: total.rows[0].n,
    oldest: total.rows[0].oldest,
    holds: rows.map((r) => ({
      projectId: String(r.project_id),
      projectName: r.name,
      slackId: r.slack_id,
      shipId: r.details.shipId ?? null,
      sequence: r.details.sequence ?? null,
      approvedHours: r.details.approvedHours ?? null,
      cap: r.details.cap ?? null,
      heldAt: r.at,
    })),
  };
}

export async function releaseHoursHold(actor, projectId, rawReason) {
  const reason = sanitize(String(rawReason ?? "")).trim();
  if (reason.length < 10 || reason.length > 500) throw new StoreError(400, "the reason must be 10 to 500 characters");
  if (!/^[1-9]\d{0,17}$/.test(String(projectId))) throw new StoreError(404, "that project doesn't exist");
  return adminStore.transaction(async (client) => {
    const project = await client.query("SELECT id, name, slack_id FROM projects WHERE id = $1 FOR UPDATE", [projectId]);
    if (!project.rows[0]) throw new StoreError(404, "that project doesn't exist");
    const target = `project:${projectId}`;
    const everHeld = await client.query("SELECT 1 FROM admin_log WHERE action = 'review.t2.held_hours' AND target = $1 LIMIT 1", [target]);
    if (!everHeld.rows[0]) throw new StoreError(404, "that project has no hours hold");
    const open = await client.query(`SELECT * FROM (${UNRELEASED}) u WHERE u.target = $1 ORDER BY u.id`, [target]);
    const released = [];
    for (const hold of open.rows) {
      const { shipId = null, sequence = null, flagId = null } = hold.details;
      await writeLog(client, actor, "review.t2.hours_released", target, project.rows[0].slack_id, { project: project.rows[0].name, via: actor.via ?? "admin", shipId, sequence, reason, flagId });
      if (flagId) {
        const cleared = await client.query("UPDATE user_flags SET cleared_at = now(), cleared_by = $3 WHERE id = $1 AND slack_id = $2 AND cleared_at IS NULL RETURNING note", [flagId, project.rows[0].slack_id, actor.slackId]);
        if (cleared.rows[0]) await writeLog(client, actor, "user.unflag", `user:${project.rows[0].slack_id}`, project.rows[0].slack_id, { flag: String(flagId), note: cleared.rows[0].note });
      }
      if (Number.isInteger(sequence)) await client.query("UPDATE projects SET thesis_sequence = greatest($2::int - 1, 0) WHERE id = $1 AND thesis_sequence = $2::int", [projectId, sequence]);
      released.push({ shipId, sequence });
    }
    return { projectId: String(projectId), released: released.length > 0, holds: released };
  });
}

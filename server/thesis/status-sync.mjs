import { appStore } from "../app-store.mjs";
import { applyDelivery } from "./webhook.mjs";
import { ingestConfig, readStatus } from "./ingest.mjs";
import { thesisMode } from "./mode.mjs";

const TICK_MS = 30 * 60_000;
const QUIET_HOURS = 6;
const BATCH = 50;
const EVENTS = { approved: "review.approved", changes: "review.changes", rejected: "review.rejected" };

export function statusAsDelivery(status) {
  const event = EVENTS[status?.decision];
  if (!event || !Number.isInteger(status.sequence) || status.sequence < 1 || !status.review || typeof status.id !== "string") return null;
  return {
    event,
    payload_version: 2,
    sequence: status.sequence,
    id: status.id,
    external_id: status.external_id,
    ship_version: status.version,
    ship_phase: status.phase,
    stage: status.stage ?? null,
    actor: null,
    decision: status.decision,
    review: status.review,
    stages: Array.isArray(status.stages) ? status.stages : [],
    ...(event === "review.rejected" && { rejection: { reason: "review", permanent: status.permanent === true, stage: null } }),
  };
}

// a stage event that never arrived leaves the project showing an old stage, so an open ship's stage is
// copied from its status. the sequence is not stored: a delivery still being retried must apply as usual
async function repairStage(db, project, status) {
  if (!status || status.decision || status.id !== project.thesis_ship_id || typeof status.phase !== "string") return false;
  if (!Number.isInteger(status.sequence) || status.sequence < project.thesis_sequence) return false;
  const { rowCount } = await db.query(
    `UPDATE projects SET thesis_phase = $2, thesis_stage = $3
     WHERE id = $1 AND status = 'submitted' AND thesis_ship_id = $4 AND thesis_sequence <= $5
       AND (thesis_phase IS DISTINCT FROM $2 OR thesis_stage IS DISTINCT FROM $3)`,
    [project.id, status.phase, typeof status.stage === "string" ? status.stage : null, status.id, status.sequence],
  );
  return rowCount > 0;
}

export async function syncOnce({ config = ingestConfig(), appUrl = process.env.APP_URL ?? "" } = {}) {
  const out = { checked: 0, applied: 0, repaired: 0, skipped: 0, failed: 0 };
  if (!thesisMode() || config.missing.length) return out;
  const db = await appStore.db();
  const { rows } = await db.query(
    `SELECT p.id, p.thesis_ship_id, p.thesis_sequence FROM projects p
     WHERE p.status = 'submitted' AND p.thesis_ship_id IS NOT NULL AND p.submitted_at < now() - make_interval(hours => $1)
       AND NOT EXISTS (SELECT 1 FROM thesis_deliveries d WHERE d.project_id = p.id AND d.status = 'applied' AND d.event LIKE 'review.%' AND d.event NOT IN ('review.claimed', 'review.released', 'review.fraud') AND d.applied_at > p.submitted_at)
     ORDER BY p.submitted_at LIMIT $2`,
    [QUIET_HOURS, BATCH],
  );
  for (const project of rows) {
    out.checked += 1;
    try {
      const status = await readStatus({ shipId: project.thesis_ship_id }, config);
      if (await repairStage(db, project, status)) {
        out.repaired += 1;
        continue;
      }
      const body = statusAsDelivery(status);
      if (!body || body.sequence <= project.thesis_sequence) {
        out.skipped += 1;
        continue;
      }
      const result = await applyDelivery(body, `poll:${body.id}:${body.sequence}`, { appUrl });
      if (result.ignored || result.duplicate) out.skipped += 1;
      else out.applied += 1;
    } catch (err) {
      out.failed += 1;
      console.warn(`thesis: status sync for project ${project.id} failed: ${err?.message ?? err}`);
    }
  }
  return out;
}

let timer = null;

export function startThesisStatusSync() {
  if (timer) return;
  timer = setInterval(() => void syncOnce().catch((err) => console.error("thesis status sync failed:", err?.message ?? err)), TICK_MS);
  timer.unref();
}

export function stopThesisStatusSync() {
  clearInterval(timer);
  timer = null;
}

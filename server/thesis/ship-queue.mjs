import { appStore } from "../app-store.mjs";
import { IngestError, ingestConfig, loadShipPayload, readStatus, sendShip, shipPayloadProblem, withdrawShip } from "./ingest.mjs";
import { thesisMode } from "./mode.mjs";
import { enqueueThesisShip } from "./ship-enqueue.mjs";

export { enqueueThesisShip };

export const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000];
export const HOURLY_DELAY_MS = 60 * 60_000;
export const HOURLY_RETRIES = 48;
export const MAX_ATTEMPTS = RETRY_DELAYS_MS.length + HOURLY_RETRIES + 1;
const TICK_MS = 30_000;
const BATCH = 10;
const STALE_CLAIM = "10 minutes";
const MAX_ERROR = 500;

const OPEN_PHASES = new Set(["processing", "review", "fraud_review", "under_review", "second_pass"]);

const retryDelayMs = (attempt) => RETRY_DELAYS_MS[attempt - 1] ?? HOURLY_DELAY_MS;

const clip = (value) => String(value ?? "").slice(0, MAX_ERROR);

async function claimDue() {
  const db = await appStore.db();
  const { rows } = await db.query(
    `UPDATE thesis_ships SET status = 'sending', claimed_at = now(), updated_at = now()
     WHERE project_id = (
       SELECT project_id FROM thesis_ships
       WHERE (status = 'pending' AND next_attempt_at <= now()) OR (status = 'sending' AND claimed_at < now() - interval '${STALE_CLAIM}')
       ORDER BY next_attempt_at, project_id LIMIT 1 FOR UPDATE SKIP LOCKED
     ) RETURNING project_id, cycle, attempts, claimed_at`,
  );
  return rows[0] ? { projectId: String(rows[0].project_id), cycle: rows[0].cycle, attempts: rows[0].attempts, claimedAt: rows[0].claimed_at } : null;
}

async function finish(claim, { status, error = "", shipId = null, retryInMs = 0 }) {
  const db = await appStore.db();
  const { rowCount } = await db.query(
    `UPDATE thesis_ships SET status = $3, last_error = $4, attempts = attempts + 1, ship_id = coalesce($5, ship_id),
       next_attempt_at = now() + make_interval(secs => $6::double precision), claimed_at = NULL,
       sent_at = CASE WHEN $3 = 'sent' THEN now() ELSE sent_at END, updated_at = now()
     WHERE project_id = $1 AND status = 'sending' AND date_trunc('milliseconds', claimed_at) = $2::timestamptz`,
    [claim.projectId, claim.claimedAt, status, clip(error), shipId, retryInMs / 1000],
  );
  if (rowCount > 0 && status === "failed") console.error(`thesis: ship for project ${claim.projectId} failed after ${claim.attempts + 1} attempts`);
  return rowCount > 0;
}

async function markPermanentlyRejected(claim, shipId) {
  const db = await appStore.db();
  await db.query(
    `UPDATE projects SET permanently_rejected = true, status = CASE WHEN status = 'submitted' AND NOT is_update THEN 'rejected' ELSE status END,
       review_stage = NULL, thesis_ship_id = coalesce($2, thesis_ship_id), thesis_phase = 'reviewed', updated_at = now() WHERE id = $1`,
    [claim.projectId, shipId],
  );
}

async function openShip(projectId, shipId, config) {
  const status = await readStatus(shipId ? { shipId } : { externalId: projectId }, config);
  const bound = status && String(status.external_id) === String(projectId) && (!shipId || status.id === shipId);
  if (!bound || !OPEN_PHASES.has(status.phase) || status.decision) {
    throw new IngestError("Thesis answered already_queued but its status shows no open ship for this project", { transient: true, code: "already_queued" });
  }
  return { id: typeof status.id === "string" ? status.id : null, phase: status.phase };
}

export async function processShip(claim, config = ingestConfig()) {
  const db = await appStore.db();
  try {
    const { rows } = await db.query("SELECT * FROM projects WHERE id = $1", [claim.projectId]);
    const project = rows[0];
    if (!project || project.status !== "submitted") {
      if (project) {
        const withdrawn = await withdrawShip(project.id, config);
        await finish(claim, { status: "failed", error: `the project is no longer in review, nothing was sent (${withdrawn.status === "withdrawn" ? "the ship was withdrawn from Thesis" : "Thesis held no open ship"})`, shipId: withdrawn.shipId });
        return { ok: false, skipped: true, withdrawn: withdrawn.status === "withdrawn" };
      }
      await finish(claim, { status: "failed", error: "the project is no longer in review, nothing was sent" });
      return { ok: false, skipped: true };
    }
    const payload = await loadShipPayload(project);
    const problem = shipPayloadProblem(payload);
    if (problem) {
      await finish(claim, { status: "failed", error: `not ready for Thesis: ${problem}` });
      return { ok: false, error: problem };
    }
    const result = await sendShip(payload, config);
    if (result.outcome === "permanently_rejected") {
      await markPermanentlyRejected(claim, result.shipId);
      await finish(claim, { status: "failed", error: "Thesis refused the ship: it was rejected permanently", shipId: result.shipId });
      return { ok: false, permanentlyRejected: true };
    }
    let shipId = result.shipId;
    let phase = null;
    if (result.outcome === "already_queued") {
      const open = await openShip(claim.projectId, result.shipId, config);
      shipId = open.id ?? shipId;
      phase = open.phase;
    }
    await db.query("UPDATE projects SET thesis_ship_id = coalesce($2, thesis_ship_id), thesis_phase = coalesce($3, thesis_phase, 'processing') WHERE id = $1", [claim.projectId, shipId, phase]);
    await finish(claim, { status: "sent", shipId });
    return { ok: true, ...result, shipId };
  } catch (err) {
    const transient = err instanceof IngestError ? err.transient : true;
    const message = err instanceof IngestError ? err.message : "unexpected error while sending (see server logs)";
    if (!(err instanceof IngestError)) console.error(`thesis: ship for project ${claim.projectId} failed:`, err?.name ?? err);
    const attempt = claim.attempts + 1;
    if (!(err instanceof IngestError)) {
      await finish(claim, { status: "pending", error: `attempt ${attempt} failed, retrying: ${message}`, retryInMs: HOURLY_DELAY_MS });
    } else if (transient && attempt < MAX_ATTEMPTS) {
      await finish(claim, { status: "pending", error: `attempt ${attempt} failed, retrying: ${message}`, retryInMs: retryDelayMs(attempt) });
    } else {
      await finish(claim, { status: "failed", error: transient ? `gave up after ${attempt} attempts: ${message}` : message });
    }
    return { ok: false, error: message };
  }
}

let running = null;
let again = false;
let timer = null;

async function drain() {
  do {
    again = false;
    if (!thesisMode() || !process.env.DATABASE_URL) return;
    const config = ingestConfig();
    if (config.missing.length) return;
    for (let i = 0; i < BATCH; i++) {
      const claim = await claimDue();
      if (!claim) break;
      await processShip(claim, config);
    }
  } while (again);
}

export function kickThesisShipWorker() {
  if (running) {
    again = true;
    return running;
  }
  running = drain()
    .catch((err) => console.error("thesis ship worker failed:", err?.message ?? err))
    .finally(() => {
      running = null;
    });
  return running;
}

export function startThesisShipWorker() {
  if (timer) return;
  timer = setInterval(kickThesisShipWorker, TICK_MS);
  timer.unref();
  void kickThesisShipWorker();
}

export function stopThesisShipWorker() {
  clearInterval(timer);
  timer = null;
  return running ?? Promise.resolve();
}

export async function retryThesisShip(projectId) {
  const db = await appStore.db();
  const { rows } = await db.query(
    "UPDATE thesis_ships SET status = 'pending', attempts = 0, last_error = '', next_attempt_at = now(), claimed_at = NULL, updated_at = now() WHERE project_id = $1 AND status = 'failed' RETURNING project_id",
    [String(projectId)],
  );
  if (rows[0]) void kickThesisShipWorker();
  return rows[0] ?? null;
}

export async function thesisShipFor(projectId) {
  const db = await appStore.db();
  const { rows } = await db.query("SELECT * FROM thesis_ships WHERE project_id = $1", [String(projectId)]);
  return rows[0] ?? null;
}

export async function listFailedThesisShips({ limit = 50, offset = 0 } = {}) {
  const db = await appStore.db();
  const seeded = process.env.NODE_ENV === "production" ? "AND p.slack_id !~ '^UFAKE'" : "";
  const { rows } = await db.query(
    `SELECT t.project_id, p.name AS project_name, t.attempts, t.last_error, t.updated_at, count(*) OVER ()::int AS total
     FROM thesis_ships t JOIN projects p ON p.id = t.project_id
     WHERE t.status = 'failed' ${seeded}
     ORDER BY t.updated_at DESC, t.project_id DESC LIMIT $1 OFFSET $2`,
    [limit, offset],
  );
  return { rows, total: rows[0]?.total ?? 0 };
}

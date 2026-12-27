import { lockBalance } from "../app-store.mjs";
import { HOURS_SLACK, PROJECT_SELECT, adminStore, toProject, trackedHoursCap } from "../admin-store.mjs";
import { evidenceFor } from "../review-evidence.mjs";
import { isSlackId } from "../slack-invite.mjs";
import { hmacHex, safeEqual } from "../keys.mjs";
import { clientIp, createRateLimiter, json, origin, rateKey, send } from "../http.mjs";
import { afterCommit, applyReviewDecision, hours, makerBanned, requeueProject, writeLog } from "./review-effects.mjs";
import { thesisMode } from "./mode.mjs";
import { hoursReleaseFor } from "./hours-hold.mjs";

const MAX_BODY = 1024 * 1024;
const addressLimit = createRateLimiter({ limit: 1200, windowMs: 60_000 });
const WINDOW_S = 300;
const MAX_APPROVED_HOURS = 100000;
const TIME_FIELDS = [["approved_seconds", 1], ["approved_minutes", 60], ["approved_hours", 3600]];
const DELIVERY_ID = /^[A-Za-z0-9._:-]{1,200}$/;
const PROJECT_ID = /^[1-9]\d{0,17}$/;
const FINAL_EVENTS = new Set(["review.approved", "review.changes", "review.rejected", "review.reverted", "review.requeued"]);
const STAGE_EVENTS = new Set(["review.claimed", "review.released", "t1.decided", "fraud.sent", "fraud.scored", "review.fraud", "t2.decided", "t3.decided", "ship.updated", "ship.withdrawn"]);
const BLANK_FIELDS = {
  trackedHours: null,
  approvedHours: null,
  hackatimeRanges: "",
  hackatimeUserId: "",
  technicalNotes: "",
  justification: "",
  deflationReason: "",
  duplicateJustification: "",
  ageJustification: "",
  additionalJustification: "",
  lapseLinks: "",
  challengeHours: null,
};

const text = (value, max = 2000) => (typeof value === "string" ? value.trim().slice(0, max) : "");
const list = (value) => (Array.isArray(value) ? value.map((item) => text(item)).filter(Boolean) : []);
const seconds = (value) => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null);
const usDate = (value) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value ?? "");
  return match ? `${Number(match[2])}/${Number(match[3])}/${match[1]}` : "";
};

export class WebhookError extends Error {
  constructor(status, code, message = code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function verifyDelivery({ headers, rawBody, secret, now = Date.now() }) {
  const timestamp = String(headers["x-ari-timestamp"] ?? "");
  const deliveryId = String(headers["x-ari-delivery-id"] ?? "");
  const signature = String(headers["x-ari-signature"] ?? "").toLowerCase();
  if (!/^\d{1,12}$/.test(timestamp) || !DELIVERY_ID.test(deliveryId) || !/^[0-9a-f]{64}$/.test(signature)) throw new WebhookError(401, "invalid_signature");
  if (Math.abs(now / 1000 - Number(timestamp)) > WINDOW_S) throw new WebhookError(401, "stale_timestamp");
  if (!safeEqual(signature, hmacHex(secret, Buffer.concat([Buffer.from(`${timestamp}.${deliveryId}.`), Buffer.from(rawBody)])))) throw new WebhookError(401, "invalid_signature");
  return { timestamp, deliveryId };
}

export function approvalFields(body, { challengeHours = null, description = "" } = {}) {
  const review = body.review ?? {};
  const stages = Array.isArray(body.stages) ? body.stages : [];
  const t2 = [...stages].reverse().find((stage) => stage?.stage === "t2" && stage.decision === "approved") ?? [...stages].reverse().find((stage) => stage?.stage === "t2") ?? null;
  const handbook = { ...(review.justification ?? {}), ...(t2?.handbook ?? {}) };
  const block = t2?.justification ?? {};
  const given = TIME_FIELDS.filter(([key]) => review[key] !== undefined && review[key] !== null);
  if (!given.length) throw new WebhookError(422, "invalid", "the approval carries no approved time");
  if (given.some(([key]) => seconds(review[key]) === null)) throw new WebhookError(422, "invalid", "the approved time is not a finite, non-negative number");
  const candidates = given.map(([key, unit]) => review[key] * unit);
  const spread = Math.max(...candidates) - Math.min(...candidates);
  if (spread > Math.max(90, Math.max(...candidates) * 0.05)) throw new WebhookError(422, "invalid", "the approved seconds, minutes and hours disagree");
  const approvedSeconds = candidates[0];
  const approvedHours = hours(approvedSeconds / 3600);
  if (!Number.isFinite(approvedHours) || approvedHours > MAX_APPROVED_HOURS) throw new WebhookError(422, "invalid", "the approved time is out of range");
  const tracked = seconds(t2?.hours?.tracked_seconds);
  const trackedHours = Math.max(approvedHours, tracked === null ? approvedHours : hours(tracked / 3600));
  const projects = Array.isArray(block.hackatime?.projects) ? block.hackatime.projects : [];
  const composedRanges = projects
    .map((entry) => [text(entry?.name, 80), usDate(entry?.from), usDate(entry?.to)])
    .filter(([name]) => name)
    .map(([name, from, to]) => (from && to ? `${name} ${from}-${to}` : name))
    .join(", ");
  const additional = list(block.additional).join("\n");
  const hoursReasoning = [
    text(handbook.hours_justification) || text(block.hours_justification),
    text(handbook.hours_reasoning) || text(block.ai_justification),
  ].filter(Boolean).join("\n");
  const technical = text(handbook.technical_features) || list(block.technical_features).join("; ") || text(description);
  return {
    trackedHours,
    approvedHours,
    hackatimeRanges: text(handbook.hackatime_projects) || composedRanges,
    hackatimeUserId: text(handbook.hackatime_user_id, 40) || text(block.hackatime?.user_id === null || block.hackatime?.user_id === undefined ? "" : String(block.hackatime.user_id), 40),
    technicalNotes: technical,
    justification: hoursReasoning || additional,
    deflationReason: text(handbook.deflation_reason) || text(block.deflation_reason),
    duplicateJustification: text(handbook.duplicate_justification) || text(block.duplicate_justification),
    ageJustification: text(handbook.age_justification) || text(block.age_justification),
    additionalJustification: text(handbook.additional_justification) || (hoursReasoning ? additional : ""),
    lapseLinks: text(handbook.lapse_links) || text(list(block.lapse_links).join("\n")),
    challengeHours,
    challengeSecondsOverride: seconds(t2?.hours?.challenge_seconds),
  };
}

export function capOverride(body) {
  const review = body.review ?? {};
  const reason = text(review.override_reason, 500);
  return review.override_cap === true && reason ? { reason } : null;
}

export function approvalHoursCap(project, hackatime) {
  const verified = trackedHoursCap(project, hackatime);
  const bounds = [verified, project.claimedHours].filter((value) => typeof value === "number");
  return bounds.length ? hours(Math.max(...bounds) + HOURS_SLACK) : null;
}

function reviewerOf(body) {
  const stages = Array.isArray(body.stages) ? body.stages : [];
  const finalStage = [...stages].reverse().find((stage) => stage?.reviewer) ?? null;
  const person = body.review?.reviewer ?? body.actor ?? finalStage?.reviewer ?? {};
  const slackId = isSlackId(person.slack_id) ? person.slack_id : isSlackId(body.actor?.slack_id) ? body.actor.slack_id : "thesis";
  const name = text(body.actor?.name ?? finalStage?.reviewer?.name ?? person.name, 80) || slackId;
  return { slackId, name, role: "reviewer" };
}

async function loadProject(db, id) {
  if (!PROJECT_ID.test(id)) return null;
  const { rows } = await db.query(`${PROJECT_SELECT} WHERE p.id = $1`, [id]);
  return rows[0] ? toProject(rows[0]) : null;
}

async function challengeHoursFor(project, body, approvedHours, evidence) {
  if (!(project.challengeMultiplier > 1)) return { hours: null, total: null };
  const stages = Array.isArray(body.stages) ? body.stages : [];
  const t2 = [...stages].reverse().find((stage) => stage?.stage === "t2");
  const override = seconds(t2?.hours?.challenge_seconds);
  if (override !== null) return { hours: Math.min(hours(override / 3600), approvedHours), total: null };
  const found = evidence?.hackatime;
  if (found?.status !== "ok" || typeof found.challengeSeconds !== "number") throw new WebhookError(503, "hackatime_unavailable", "Hackatime can't answer the challenge hours right now");
  return { hours: Math.min(hours(found.challengeSeconds / 3600), approvedHours), total: found.totalSeconds };
}

async function claimDelivery(client, delivery) {
  const inserted = await client.query(
    "INSERT INTO thesis_deliveries (delivery_id, event, ship_id, project_id, sequence, status) VALUES ($1, $2, $3, $4, $5, 'applying') ON CONFLICT (delivery_id) DO NOTHING RETURNING delivery_id",
    [delivery.deliveryId, delivery.event, delivery.shipId, delivery.projectId, delivery.sequence],
  );
  if (inserted.rows[0]) return true;
  const current = await client.query("SELECT status FROM thesis_deliveries WHERE delivery_id = $1 FOR UPDATE", [delivery.deliveryId]);
  if (current.rows[0]?.status === "refused") throw new WebhookError(409, "approval_not_applied", "this delivery was refused earlier and stays refused");
  if (current.rows[0]?.status !== "failed") return false;
  await client.query("UPDATE thesis_deliveries SET status = 'applying', error = '', received_at = now() WHERE delivery_id = $1", [delivery.deliveryId]);
  return true;
}

const settle = (client, delivery, status, error = "") =>
  client.query("UPDATE thesis_deliveries SET status = $2, error = $3, applied_at = now() WHERE delivery_id = $1", [delivery.deliveryId, status, error.slice(0, 300)]);

async function recordFailure(delivery, err) {
  try {
    const db = await adminStore.db();
    await db.query(
      `INSERT INTO thesis_deliveries (delivery_id, event, ship_id, project_id, sequence, status, error) VALUES ($1, $2, $3, $4, $5, $7, $6)
       ON CONFLICT (delivery_id) DO UPDATE SET status = $7, error = $6 WHERE thesis_deliveries.status = 'failed'`,
      [delivery.deliveryId, delivery.event, delivery.shipId, delivery.projectId, delivery.sequence, String(err?.message ?? err).slice(0, 300), err instanceof WebhookError && (err.status === 404 || err.status === 409) ? "refused" : "failed"],
    );
  } catch {}
}

const inflight = new Set();

async function settledEarlier(db, deliveryId) {
  const { rows } = await db.query("SELECT status FROM thesis_deliveries WHERE delivery_id = $1", [deliveryId]);
  const status = rows[0]?.status;
  if (status === "refused") throw new WebhookError(409, "approval_not_applied", "this delivery was refused earlier and stays refused");
  return Boolean(status) && status !== "failed";
}

const permanentOf = (body) => body.rejection?.permanent === true || body.permanent === true;

export async function applyDelivery(body, deliveryId, options = {}) {
  if (inflight.has(deliveryId)) return { ok: true, duplicate: true };
  inflight.add(deliveryId);
  try {
    return await applyOnce(body, deliveryId, options);
  } finally {
    inflight.delete(deliveryId);
  }
}

async function applyOnce(body, deliveryId, { appUrl = "" } = {}) {
  const event = String(body.event ?? "");
  const version2 = body.payload_version === 2 && Number.isInteger(body.sequence) && body.sequence >= 1;
  const delivery = {
    deliveryId,
    event,
    shipId: typeof body.id === "string" ? body.id.slice(0, 40) : null,
    projectId: PROJECT_ID.test(String(body.external_id ?? "")) ? String(body.external_id) : null,
    sequence: version2 ? body.sequence : null,
  };
  const approval = event === "review.approved";
  const known = FINAL_EVENTS.has(event) || STAGE_EVENTS.has(event);
  const db = await adminStore.db();
  if (await settledEarlier(db, deliveryId)) return { ok: true, duplicate: true };
  const preloaded = delivery.projectId ? await loadProject(db, delivery.projectId) : null;
  let challenge = { hours: null, total: null };
  const approving = event === "review.approved" && preloaded?.status === "submitted";
  const approvedHours = approving ? approvalFields(body).approvedHours : 0;
  const evidence = approving ? await evidenceFor(preloaded, { refresh: true }).catch(() => null) : null;
  if (approving) challenge = await challengeHoursFor(preloaded, body, approvedHours, evidence);

  let outcome;
  try {
    outcome = await adminStore.transaction(async (client) => {
      if (!(await claimDelivery(client, delivery))) return { duplicate: true };
      if (!known) {
        await settle(client, delivery, "ignored", "unknown event");
        return { ignored: true };
      }
      if (!preloaded) {
        if (approval) throw new WebhookError(404, "unknown_project", "the approval names a project this app does not have");
        await settle(client, delivery, "ignored", "unknown project");
        return { ignored: true };
      }
      await lockBalance(client, preloaded.user.slackId);
      const locked = await client.query(`${PROJECT_SELECT} WHERE p.id = $1 FOR UPDATE OF p`, [preloaded.id]);
      const project = toProject(locked.rows[0]);
      const stored = locked.rows[0];
      const makerSlackId = body.maker?.slack_id;
      if (makerSlackId !== undefined && makerSlackId !== project.user.slackId) {
        if (approval) throw new WebhookError(409, "maker_mismatch", "the approval names a different maker than the project's");
        await settle(client, delivery, "ignored", "maker mismatch");
        return { ignored: true };
      }
      if (stored.thesis_ship_id && delivery.shipId && stored.thesis_ship_id !== delivery.shipId) {
        if (approval) throw new WebhookError(503, "approval_not_applied", "the approval is for a different ship than the one stored for the project");
        await settle(client, delivery, "ignored", "different ship");
        return { ignored: true };
      }
      const approvalHeld = async () => {
        const held = await client.query(
          `SELECT 1 FROM admin_log h WHERE h.action = ANY('{review.t2.held_banned,review.t2.held_hours}'::text[]) AND h.target = $1 AND h.details::jsonb->>'shipId' IS NOT DISTINCT FROM $2::text AND ($3::int IS NULL OR (h.details::jsonb->>'sequence')::int >= $3::int)
             AND NOT (h.action = 'review.t2.held_hours' AND EXISTS (
               SELECT 1 FROM admin_log r WHERE r.action = 'review.t2.hours_released' AND r.target = h.target
                 AND r.details::jsonb->>'shipId' IS NOT DISTINCT FROM h.details::jsonb->>'shipId' AND r.details::jsonb->>'sequence' IS NOT DISTINCT FROM h.details::jsonb->>'sequence'))
           LIMIT 1`,
          [`project:${project.id}`, delivery.shipId == null ? null : String(delivery.shipId), delivery.sequence ?? null],
        );
        return held.rows.length > 0;
      };
      if (version2 && body.sequence <= stored.thesis_sequence) {
        await settle(client, delivery, "ignored", "sequence not above the stored one");
        return { ignored: true };
      }
      if (!version2 && stored.thesis_sequence > 0 && !(approval && (await approvalHeld()))) {
        await settle(client, delivery, "ignored", "no sequence once the project has a stored one");
        return { ignored: true };
      }
      const display = (extra = {}) =>
        client.query(
          `UPDATE projects SET thesis_sequence = CASE WHEN $2::int IS NULL THEN thesis_sequence ELSE $2::int END, thesis_ship_id = coalesce($3, thesis_ship_id),
             thesis_stage = $4, thesis_phase = coalesce($5, thesis_phase)${extra.permanent ? ", permanently_rejected = true" : ""} WHERE id = $1`,
          [project.id, delivery.sequence, delivery.shipId, typeof body.stage === "string" ? body.stage : null, typeof body.ship_phase === "string" ? body.ship_phase : null],
        );
      if (STAGE_EVENTS.has(event)) {
        await display();
        await settle(client, delivery, "applied");
        return { applied: true, display: true };
      }

      const actor = reviewerOf(body);
      const thesis = { shipId: delivery.shipId, sequence: delivery.sequence, event };
      const note = text(body.review?.note_to_maker, 1800);
      const noteFor = (fallback) => note || fallback;
      let result = null;
      let stage = null;
      let decision = null;

      if (event === "review.approved") {
        if (project.status !== "submitted") throw new WebhookError(409, "approval_not_applied", `the approval was not applied, the project is ${project.status}`);
        if (await makerBanned(client, project.user.slackId)) {
          const reason = "Thesis approved this project while its maker is banned, so nothing was credited or shipped";
          await writeLog(client, actor, "review.t2.held_banned", `project:${project.id}`, project.user.slackId, { project: project.name, via: "thesis", deliveryId, ...thesis });
          await client.query("INSERT INTO user_flags (slack_id, note, created_by) VALUES ($1, $2, $3)", [project.user.slackId, `${reason} ("${project.name}")`, actor.slackId]);
          // storing the sequence turns a resend of this approval into a no-op, so lifting the ban never applies it
          await client.query("UPDATE projects SET thesis_sequence = coalesce($2::int, thesis_sequence), thesis_ship_id = coalesce($3, thesis_ship_id) WHERE id = $1", [project.id, delivery.sequence, delivery.shipId]);
          await settle(client, delivery, "refused", "the maker is banned, approval held");
          return { held: "ban" };
        }
        // a resend of a held approval stays refused, including v1 copies that carry no sequence; a later decision on the ship (higher sequence) or a new ship goes through
        if (await approvalHeld()) {
          await settle(client, delivery, "refused", "an approval for this project was held while its maker was banned");
          return { held: "ban" };
        }
        const proposedHours = approvalFields(body).approvedHours;
        const hoursCap = approvalHoursCap(project, evidence?.hackatime);
        const released = await hoursReleaseFor(client, project.id, delivery.shipId, delivery.sequence);
        // during a Hackatime outage the cap is unknown, so ask Thesis to resend instead of holding for good
        if (!released && (hoursCap === null || proposedHours > hoursCap) && (!evidence || evidence.hackatime?.transient) && !capOverride(body)) {
          throw new WebhookError(503, "hackatime_unavailable", "Hackatime can't answer right now, so the approved hours can't be checked yet");
        }
        if (released) {
          await writeLog(client, actor, "review.t2.hours_cap_override", `project:${project.id}`, project.user.slackId, { project: project.name, via: "thesis", deliveryId, approvedHours: proposedHours, cap: hoursCap, reason: released.reason, released: true, ...thesis });
        } else if (hoursCap === null || proposedHours > hoursCap) {
          const override = capOverride(body);
          if (!override) {
            const reason = hoursCap === null
              ? `Thesis approved ${proposedHours}h but there is no tracked or declared time to check it against, so nothing was credited or shipped`
              : `Thesis approved ${proposedHours}h, more than the ${hoursCap}h this project tracked or declared, so nothing was credited or shipped`;
            const flag = await client.query("INSERT INTO user_flags (slack_id, note, created_by) VALUES ($1, $2, $3) RETURNING id", [project.user.slackId, `${reason} ("${project.name}")`, actor.slackId]);
            await writeLog(client, actor, "review.t2.held_hours", `project:${project.id}`, project.user.slackId, { project: project.name, via: "thesis", deliveryId, approvedHours: proposedHours, cap: hoursCap, flagId: flag.rows[0].id, ...thesis });
            await client.query("UPDATE projects SET thesis_sequence = coalesce($2::int, thesis_sequence), thesis_ship_id = coalesce($3, thesis_ship_id) WHERE id = $1", [project.id, delivery.sequence, delivery.shipId]);
            await settle(client, delivery, "refused", "the approved hours are above the project's tracked or declared time, approval held");
            return { held: "hours" };
          }
          await writeLog(client, actor, "review.t2.hours_cap_override", `project:${project.id}`, project.user.slackId, { project: project.name, via: "thesis", deliveryId, approvedHours: proposedHours, cap: hoursCap, reason: override.reason, ...thesis });
        }
        const fields = { ...approvalFields(body, { challengeHours: challenge.hours, description: project.description }) };
        delete fields.challengeSecondsOverride;
        stage = "t2";
        decision = "approved";
        result = await applyReviewDecision(client, {
          project,
          saved: stored.approved_snapshot,
          where: "t2",
          stage,
          decision,
          fields,
          checklist: {},
          noteToMaker: note,
          internalNote: "",
          snapshot: { source: "thesis", shipId: delivery.shipId, sequence: delivery.sequence, statusBefore: project.status, stageBefore: project.reviewStage, shellRate: project.shellRate, isUpdate: project.isUpdate, baselineHours: project.baselineHours, claimedHours: project.claimedHours },
          actor,
          source: "thesis",
          deliveryId,
          evidenceTotalSeconds: challenge.total,
          thesis,
        });
      } else if (event === "review.changes" || event === "review.rejected") {
        if (project.status !== "submitted") {
          await settle(client, delivery, "ignored", `project is ${project.status}`);
          return { ignored: true };
        }
        decision = event === "review.changes" ? "changes" : "rejected";
        stage = project.reviewStage ?? "t1";
        result = await applyReviewDecision(client, {
          project,
          saved: stored.approved_snapshot,
          where: stage,
          stage,
          decision,
          fields: { ...BLANK_FIELDS },
          checklist: {},
          noteToMaker: noteFor(decision === "changes" ? "Changes were requested in review." : "This project was rejected in review."),
          internalNote: text(body.review?.audit_note),
          snapshot: { source: "thesis", shipId: delivery.shipId, sequence: delivery.sequence, statusBefore: project.status, stageBefore: project.reviewStage, isUpdate: project.isUpdate },
          actor,
          source: "thesis",
          deliveryId,
          thesis,
        });
      } else if (event === "review.reverted" || (event === "review.requeued" && project.status === "approved")) {
        if (project.status !== "approved") {
          await settle(client, delivery, "ignored", `project is ${project.status}`);
          return { ignored: true };
        }
        stage = "t2";
        decision = "reverted";
        result = await applyReviewDecision(client, {
          project,
          saved: stored.approved_snapshot,
          where: "approved",
          stage,
          decision,
          revertToChanges: event === "review.reverted",
          fields: { ...BLANK_FIELDS },
          checklist: {},
          noteToMaker: note,
          internalNote: text(body.review?.audit_note) || note || (event === "review.requeued" ? "Requeued in Thesis." : "Reverted in Thesis."),
          snapshot: { source: "thesis", shipId: delivery.shipId, sequence: delivery.sequence, statusBefore: project.status, approvedHoursBefore: project.approvedHours, approvedShellsBefore: project.approvedShells },
          actor,
          source: "thesis",
          deliveryId,
          thesis,
        });
      } else {
        const requeued = await requeueProject(client, { project, actor, deliveryId });
        result = { ...requeued, galleryChanged: false };
      }
      const permanent = event === "review.rejected" && permanentOf(body);
      await display({ permanent });
      await settle(client, delivery, "applied");
      return { applied: true, result, stage, decision, actor };
    });
  } catch (err) {
    await recordFailure(delivery, err);
    throw err;
  }
  if (outcome.held === "hours") throw new WebhookError(409, "approval_not_applied", "the approved hours are above the project's tracked or declared time, the approval was held and nothing was applied");
  if (outcome.held) throw new WebhookError(409, "approval_not_applied", "the maker is banned, the approval was held and nothing was applied");
  if (outcome.result && outcome.decision) {
    try {
      await afterCommit(await adminStore.db(), outcome.result, { actor: outcome.actor, stage: outcome.stage, decision: outcome.decision, appUrl });
    } catch (err) {
      console.error("thesis: after-commit effects failed:", err?.message ?? err);
    }
  } else if (outcome.result?.galleryChanged) {
    await afterCommit(await adminStore.db(), outcome.result, { actor: outcome.actor ?? { slackId: "thesis", name: "thesis" }, stage: "none", decision: "requeued", appUrl }).catch(() => {});
  }
  return outcome.duplicate ? { ok: true, duplicate: true } : outcome.ignored ? { ok: true, ignored: true } : { ok: true };
}

async function readRaw(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new WebhookError(413, "too_large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function handleWebhook(req, res) {
  const secret = (process.env.THESIS_WEBHOOK_SECRET ?? "").trim();
  if (!thesisMode() || !secret) return send(res, 404, "");
  if (req.method !== "POST") return json(res, 405, { error: "method_not_allowed" });
  if (!addressLimit(rateKey(clientIp(req)))) return json(res, 429, { error: "rate_limited" }, { "retry-after": "60" });
  try {
    const rawBody = await readRaw(req);
    const { deliveryId } = verifyDelivery({ headers: req.headers, rawBody, secret });
    let body;
    try {
      body = JSON.parse(rawBody.toString("utf8"));
    } catch {
      throw new WebhookError(400, "invalid_json");
    }
    if (!body || typeof body !== "object" || Array.isArray(body) || typeof body.event !== "string") throw new WebhookError(400, "invalid_body");
    const out = await applyDelivery(body, deliveryId, { appUrl: process.env.APP_URL || origin(req) });
    return json(res, 200, out);
  } catch (err) {
    if (err instanceof WebhookError) return json(res, err.status, { error: err.code });
    console.error("thesis webhook failed:", err?.name ?? err, err?.message ?? "");
    return json(res, 500, { error: "internal_error" });
  }
}

export const thesisRoutes = { "/api/thesis/webhook": handleWebhook };

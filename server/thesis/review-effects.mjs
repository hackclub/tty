import { ACTIVE_REFERRAL_HOURS, StoreError, balanceWith, insertAdjustment } from "../app-store.mjs";
import { grantPassiveReferralReward, notifyPassiveReward } from "../referral-rewards.mjs";
import { getReferralRewards } from "../settings.mjs";
import { isBanned } from "../session.mjs";
import { announceShip } from "../announce.mjs";
import { NOTIFY, referralMessage, reviewMessage, sendMakerDm } from "../maker-dm.mjs";
import { earnedShells, formatShells } from "../../src/lib/shells.mjs";
import { currentRate } from "../rates.mjs";
import { REVIEWED_FIELDS } from "../review-schema.mjs";
import { cancelUnifiedPush, enqueueUnifiedPush, kickUnifiedWorker } from "../unified.mjs";
import { forgetGalleryProject } from "../gallery.mjs";

export const ACTIVE_REFERRAL_REASON = "referral reward: someone you referred got a project approved";

export const BANNED_MAKER = "this maker is banned, lift the ban first";

export async function makerBanned(client, slackId) {
  const { rows } = await client.query("SELECT 1 FROM bans WHERE slack_id = $1 AND lifted_at IS NULL", [slackId]);
  return rows.length > 0;
}

export async function assertMakerNotBanned(client, slackId) {
  if (await makerBanned(client, slackId)) throw new StoreError(409, BANNED_MAKER);
}

export const hours = (value) => Math.round(Number(value) * 100) / 100;
export const isSeeded = (slackId) => /^UFAKE/.test(slackId ?? "");
export const seededInProduction = (slackId) => process.env.NODE_ENV === "production" && isSeeded(slackId);
export const keepsApprovedVersion = (saved) => Boolean(saved) && typeof saved === "object" && REVIEWED_FIELDS.every((field) => Object.hasOwn(saved, field));

export const TRANSITIONS = {
  "t1:approved": { status: "submitted", stage: "t2" },
  "t1:changes": { status: "changes", stage: null },
  "t1:rejected": { status: "rejected", stage: null },
  "t2:approved": { status: "approved", stage: null },
  "t2:returned": { status: "submitted", stage: "t1" },
  "t2:changes": { status: "changes", stage: null },
  "t2:rejected": { status: "rejected", stage: null },
  "approved:reverted": { status: "submitted", stage: "t2" },
};

export async function writeLog(client, actor, action, target, userSlackId, details) {
  await client.query(
    "INSERT INTO admin_log (actor_slack_id, actor_name, action, target, user_slack_id, details) VALUES ($1, $2, $3, $4, $5, $6)",
    [actor.slackId, actor.name, action, target, userSlackId, JSON.stringify(details)],
  );
}

export async function unifiedStep(client, step) {
  await client.query("SAVEPOINT unified_step");
  const done = await step();
  await client.query(done ? "RELEASE SAVEPOINT unified_step" : "ROLLBACK TO SAVEPOINT unified_step");
}

export async function challengeOutstanding(client, projectId) {
  const { rows } = await client.query(
    "SELECT coalesce(sum(amount), 0) AS n FROM shell_adjustments WHERE (kind = 'challenge' AND ref LIKE $1) OR (kind = 'correction' AND ref LIKE $2)",
    [`${projectId}:%`, `challenge-revert:${projectId}:%`],
  );
  return Math.max(0, hours(rows[0].n));
}

export async function grantReferralReward(client, referredSlackId, actor) {
  await client.query("SAVEPOINT referral_reward");
  try {
    const amount = (await getReferralRewards()).active;
    if (!(amount > 0)) {
      await client.query("RELEASE SAVEPOINT referral_reward");
      return null;
    }
    const { rows } = await client.query(
      `SELECT r.referrer_slack_id, coalesce(s.name, 'someone') AS name,
         (SELECT coalesce(sum(approved_hours), 0) FROM projects WHERE slack_id = $1 AND (status = 'approved' OR is_update)) AS hours
       FROM referrals r LEFT JOIN rsvps s ON s.slack_id = r.referred_slack_id WHERE r.referred_slack_id = $1`,
      [referredSlackId],
    );
    const row = rows[0];
    let granted = null;
    let reward = null;
    const eligible =
      row &&
      row.referrer_slack_id !== referredSlackId &&
      hours(row.hours) >= ACTIVE_REFERRAL_HOURS &&
      !seededInProduction(referredSlackId) &&
      !seededInProduction(row.referrer_slack_id) &&
      !isBanned(row.referrer_slack_id) &&
      !isBanned(referredSlackId);
    if (eligible && row.referrer_slack_id === actor.slackId) {
      await writeLog(client, actor, "referral.reward_skipped", `user:${row.referrer_slack_id}`, row.referrer_slack_id, { referred: referredSlackId, reason: "the approver is the referrer" });
    } else if (eligible) {
      const barred = await client.query("SELECT 1 FROM bans WHERE slack_id = ANY($1) AND lifted_at IS NULL", [[referredSlackId, row.referrer_slack_id]]);
      if (!barred.rows.length) {
        granted = await insertAdjustment(client, {
          slackId: row.referrer_slack_id,
          amount,
          reason: ACTIVE_REFERRAL_REASON,
          kind: "referral_reward",
          createdBy: actor.slackId,
          ref: referredSlackId,
        });
        if (granted) await writeLog(client, actor, "referral.reward", `user:${row.referrer_slack_id}`, row.referrer_slack_id, { referred: referredSlackId, shells: amount });
        if (granted) reward = { slackId: row.referrer_slack_id, amount, name: row.name };
      }
    }
    await client.query("RELEASE SAVEPOINT referral_reward");
    return reward;
  } catch (err) {
    await client.query("ROLLBACK TO SAVEPOINT referral_reward").catch(() => {});
    console.error("couldn't grant a referral reward:", err?.message ?? err);
    return null;
  }
}

export async function grantPassiveSafely(client, referredSlackId, actor) {
  await client.query("SAVEPOINT referral_passive");
  try {
    const reward = await grantPassiveReferralReward(client, referredSlackId, actor);
    await client.query("RELEASE SAVEPOINT referral_passive");
    return reward;
  } catch (err) {
    await client.query("ROLLBACK TO SAVEPOINT referral_passive").catch(() => {});
    console.error("couldn't grant a passive referral reward:", err?.message ?? err);
    return null;
  }
}

export async function notifyMaker(db, review, message) {
  let dm;
  try {
    dm = await sendMakerDm(review.slackId, message);
  } catch {
    dm = { status: "failed", detail: "couldn't send the DM" };
  }
  if (dm.status === "failed") console.warn(`review DM for project ${review.projectId} failed: ${dm.detail}`);
  try {
    await db.query("UPDATE project_reviews SET dm_status = $2, dm_detail = $3 WHERE id = $1", [review.reviewId, dm.status, dm.detail]);
  } catch (err) {
    console.error("couldn't record the review DM result:", err?.message ?? err);
  }
  return dm;
}

export async function applyReviewDecision(client, input) {
  const { project, saved, where, stage, decision, fields, checklist, noteToMaker, internalNote, snapshot, actor, source = "tty", deliveryId = null, evidenceTotalSeconds = null, audit = {}, thesis = null } = input;
  const reviewerSlackId = input.reviewerSlackId ?? actor.slackId;
  const id = project.id;
  const slackId = project.user.slackId;
  const { hoursUncapped = false, hoursCappedAtShip = null, challengeUncapped = false } = audit;

  if (stage === "t2" && decision === "approved") await assertMakerNotBanned(client, slackId);

  let shortfall = 0;
  if (decision === "reverted" && source === "thesis") {
    const balance = await balanceWith(client, slackId);
    const bonus = await challengeOutstanding(client, id);
    shortfall = Math.max(0, hours(project.approvedShells + bonus - balance.available));
  }

  const queued = await client.query(
    `SELECT CASE
       WHEN $2 = 't1' THEN greatest(p.submitted_at, (SELECT max(created_at) FROM project_reviews WHERE project_id = $1 AND decision = 'returned'))
       WHEN $2 = 't2' THEN (SELECT max(created_at) FROM project_reviews WHERE project_id = $1 AND ((stage = 't1' AND decision = 'approved') OR decision = 'reverted'))
     END AS since FROM projects p WHERE p.id = $1`,
    [id, where],
  );
  const inserted = await client.query(
    `INSERT INTO project_reviews (project_id, stage, reviewer_slack_id, decision, tracked_hours, approved_hours, checklist, hackatime_ranges,
       technical_notes, justification, deflation_reason, duplicate_justification, age_justification, additional_justification,
       note_to_maker, internal_note, snapshot, hackatime_user_id, queued_since, cycle, previous_hours, update_note, lapse_links)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23) RETURNING id`,
    [
      id,
      stage,
      reviewerSlackId,
      decision,
      fields.trackedHours,
      fields.approvedHours,
      JSON.stringify(checklist),
      fields.hackatimeRanges,
      fields.technicalNotes,
      fields.justification,
      fields.deflationReason,
      fields.duplicateJustification,
      fields.ageJustification,
      fields.additionalJustification,
      noteToMaker,
      internalNote,
      JSON.stringify(snapshot),
      fields.hackatimeUserId,
      queued.rows[0]?.since ?? null,
      project.updates + 1,
      project.isUpdate ? project.baselineHours : null,
      project.isUpdate ? project.updateNote : "",
      fields.lapseLinks ?? "",
    ],
  );

  const revertedToChanges = decision === "reverted" && source === "thesis" && input.revertToChanges === true;
  let next = revertedToChanges ? { status: "changes", stage: null } : TRANSITIONS[`${where}:${decision}`];
  let storedHours = fields.approvedHours ?? 0;
  let storedShells = 0;
  const rate = project.shellRate ?? (await currentRate());
  let trackedBaseline = null;
  let stillUpdate = project.isUpdate;
  let updateRejected = false;
  if (where === "t2" && decision === "approved") {
    const total = evidenceTotalSeconds === null ? null : hours(evidenceTotalSeconds / 3600);
    trackedBaseline = total ?? hours(project.trackedBaseline + fields.trackedHours);
    if (project.isUpdate) storedHours = hours(project.baselineHours + fields.approvedHours);
    storedShells = hours((project.isUpdate ? project.baselineShells : 0) + earnedShells(fields.approvedHours, rate));
    stillUpdate = false;
  } else if (project.isUpdate && next.status === "rejected") {
    next = { status: "approved", stage: null };
    storedHours = project.baselineHours;
    storedShells = project.baselineShells;
    stillUpdate = false;
    updateRejected = true;
  } else if (decision === "reverted") {
    stillUpdate = false;
  }
  const restored = updateRejected && keepsApprovedVersion(saved) ? REVIEWED_FIELDS : [];
  if (restored.length) {
    await client.query(`UPDATE projects SET ${restored.map((field, i) => `${field} = $${i + 2}`).join(", ")} WHERE id = $1`, [id, ...restored.map((field) => saved[field])]);
  }
  const { rows } = await client.query(
    `UPDATE projects SET status = $2,
       review_stage = $3,
       approved_hours = CASE WHEN $2 = 'approved' THEN $4::numeric WHEN $2 IN ('submitted', 'changes') AND status = 'approved' THEN 0 ELSE approved_hours END,
       approved_shells = CASE WHEN $2 = 'approved' THEN $12::numeric WHEN $2 IN ('submitted', 'changes') AND status = 'approved' THEN 0 ELSE approved_shells END,
       shell_rate = coalesce(shell_rate, $13::numeric),
       is_update = $10,
       tracked_baseline = coalesce($11::numeric, tracked_baseline),
       tracked_hours = coalesce($5, tracked_hours),
       maker_note = CASE WHEN $6 THEN $7 ELSE maker_note END,
       reviewed_at = CASE WHEN $14::boolean THEN coalesce((approved_snapshot->>'reviewed_at')::timestamptz, reviewed_at) ELSE now() END,
       approved_snapshot = CASE WHEN $2 = 'approved' THEN NULL ELSE approved_snapshot END,
       reviewer_slack_id = $8,
       review_claimed_by = $9,
       review_claimed_at = CASE WHEN $9::text IS NULL THEN NULL ELSE now() END,
       updated_at = now()
     WHERE id = $1 RETURNING id`,
    [
      id,
      next.status,
      next.stage,
      storedHours,
      fields.trackedHours,
      next.status !== "submitted" || decision === "reverted",
      noteToMaker,
      reviewerSlackId,
      decision === "reverted" && source === "tty" ? actor.slackId : null,
      stillUpdate,
      trackedBaseline,
      storedShells,
      rate,
      updateRejected,
    ],
  );
  await writeLog(client, actor, `review.${stage}.${decision}`, `project:${id}`, slackId, {
    project: project.name,
    review: String(inserted.rows[0].id),
    from: where,
    to: next.status === "submitted" ? next.stage : next.status,
    ...(project.isUpdate && { update: true, baselineHours: project.baselineHours }),
    ...(fields.approvedHours !== null && { trackedHours: fields.trackedHours, approvedHours: fields.approvedHours, shellRate: rate, approvedShells: storedShells, ...(project.shellRate === null && { shellRateFallback: true }) }),
    ...(decision === "reverted" && { approvedHoursBefore: project.approvedHours, approvedShellsBefore: project.approvedShells }),
    ...(hoursUncapped && { hoursUncapped: true }),
    ...(hoursCappedAtShip !== null && { hoursCappedAtShip }),
    ...(challengeUncapped && { challengeHours: fields.challengeHours, challengeUncapped: true }),
    ...(restored.length && { restoredFields: restored }),
    ...(slackId === actor.slackId && source === "tty" && { selfReview: true }),
    ...(noteToMaker && { noteToMaker }),
    ...(internalNote && { note: internalNote }),
    ...(source === "thesis" && { via: "thesis", deliveryId, ...thesis }),
  });
  let referralReward = null;
  let challengeBonus = 0;
  let passiveReward = null;
  if (stage === "t2" && decision === "approved") {
    referralReward = await grantReferralReward(client, slackId, actor);
    passiveReward = await grantPassiveSafely(client, slackId, actor);
  }
  if (stage === "t2" && decision === "approved" && project.challengeMultiplier > 1 && fields.approvedHours > 0) {
    const bonusHours = Math.min(fields.challengeHours, fields.approvedHours);
    const bonus = hours(bonusHours * (project.challengeMultiplier - 1) * rate);
    if (bonus > 0) {
      const granted = await insertAdjustment(client, {
        slackId,
        amount: bonus,
        reason: `challenge ${project.challenge.title}: ${project.challengeMultiplier}x on ${bonusHours}h tracked during the challenge`,
        kind: "challenge",
        createdBy: actor.slackId,
        ref: `${id}:${inserted.rows[0].id}`,
      });
      if (granted) {
        challengeBonus = bonus;
        await writeLog(client, actor, "challenge.bonus", `project:${id}`, slackId, { challenge: project.challenge.slug, multiplier: project.challengeMultiplier, approvedHours: fields.approvedHours, shellRate: rate, challengeHours: bonusHours, shells: bonus });
      }
    }
  }
  if (decision === "reverted") {
    const bonus = await challengeOutstanding(client, id);
    if (bonus > 0) {
      await insertAdjustment(client, { slackId, amount: -bonus, reason: `challenge bonus taken back, approval of "${project.name}" reverted`, kind: "correction", createdBy: actor.slackId, ref: `challenge-revert:${id}:${inserted.rows[0].id}` });
    }
    if (shortfall > 0) {
      await client.query("INSERT INTO user_flags (slack_id, note, created_by) VALUES ($1, $2, $3)", [
        slackId,
        `Thesis reverted the approval of "${project.name}" after ${formatShells(shortfall)} of it was already spent, so the balance is ${formatShells(shortfall)} short`,
        actor.slackId,
      ]);
      await writeLog(client, actor, "review.revert_shortfall", `project:${id}`, slackId, { project: project.name, shortfall, review: String(inserted.rows[0].id), deliveryId });
    }
  }
  if (stage === "t2" && decision === "approved" && !isSeeded(slackId)) await unifiedStep(client, () => enqueueUnifiedPush(id, { client, update: project.isUpdate }));
  if (decision === "reverted") await unifiedStep(client, () => cancelUnifiedPush(id, { client, reason: "the approval was reverted in review" }));
  return {
    id: String(rows[0].id),
    reviewId: String(inserted.rows[0].id),
    projectId: id,
    slackId,
    name: project.name,
    noteToMaker,
    approvedHours: fields.approvedHours,
    approvedShells: fields.approvedHours === null ? null : earnedShells(fields.approvedHours, rate),
    totalApprovedShells: storedShells,
    isUpdate: project.isUpdate,
    challengeBonus,
    referralReward,
    passiveReward,
    shortfall,
    galleryChanged: where === "approved" || next.status === "rejected" || updateRejected,
    balance: await balanceWith(client, slackId),
  };
}

export async function requeueProject(client, { project, actor, deliveryId = null }) {
  await client.query(
    `UPDATE projects SET status = 'submitted', review_stage = 't1', submitted_at = now(), review_claimed_by = NULL, review_claimed_at = NULL,
       permanently_rejected = false, updated_at = now() WHERE id = $1`,
    [project.id],
  );
  await writeLog(client, actor, "review.requeued", `project:${project.id}`, project.user.slackId, { project: project.name, from: project.status, via: "thesis", deliveryId });
  return { projectId: project.id, slackId: project.user.slackId, galleryChanged: project.status === "approved" };
}

export async function afterCommit(db, result, { actor, stage, decision, appUrl = "" }) {
  if (result.galleryChanged) forgetGalleryProject(result.projectId);
  if (stage === "t2" && decision === "approved") {
    kickUnifiedWorker();
    await announceShip(result.projectId, { actor, isUpdate: result.isUpdate });
  }
  const dm = NOTIFY.has(`${stage}:${decision}`)
    ? await notifyMaker(db, result, reviewMessage({ decision, project: result.name, approvedShells: result.approvedShells, note: result.noteToMaker, appUrl, isUpdate: result.isUpdate, challengeBonus: result.challengeBonus }))
    : null;
  if (result.referralReward) {
    const reward = result.referralReward;
    await sendMakerDm(reward.slackId, referralMessage({ name: reward.name, amount: reward.amount, appUrl })).catch((err) => console.warn("referral reward DM failed:", err?.message ?? err));
  }
  if (result.passiveReward) await notifyPassiveReward(result.passiveReward, appUrl);
  return dm;
}

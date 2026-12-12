import { ACTIVE_REFERRAL_HOURS, MAX_ADJUSTMENT, appStore, balanceWith, insertAdjustment, lockBalance, StoreError } from "./app-store.mjs";
import { setBannedLocally } from "./bans.mjs";
import { isOwner } from "./owner.mjs";
import { sealFulfilment, openFulfilment } from "./sealed.mjs";
import { getReferralRewards } from "./settings.mjs";
import { grantPassiveReferralReward, notifyPassiveReward } from "./referral-rewards.mjs";
import { isBanned } from "./session.mjs";
import { isSlackId } from "./slack-invite.mjs";
import { hackatimeStartDate } from "./hackatime.mjs";
import { hackatimeStore } from "./hackatime-store.mjs";
import { identityFor, identityStore } from "./identity-store.mjs";
import { announceShip } from "./announce.mjs";
import { NOTIFY, orderMessage, referralMessage, reviewMessage, sendMakerDm } from "./maker-dm.mjs";
import { earnedShells, formatShells } from "../src/lib/shells.mjs";
import { currentRate } from "./rates.mjs";
import { REVIEWED_FIELDS, REVIEW_SCHEMA } from "./review-schema.mjs";
import { cachedEvidence, evidenceFlags, evidenceFor, normaliseRepoUrl } from "./review-evidence.mjs";
import { BUSY_QUEUE_LENGTH, QUEUE_ORDER, REVIEW_GAP_MAX_MINUTES, isFastPass, perReviewMinutes, waitMinutes } from "./queue-config.mjs";
import { IDENTITY_FIELDS, cancelUnifiedPush, enqueueUnifiedPush, kickUnifiedWorker, screenshotUrlProblem, unifiedPushFor } from "./unified.mjs";
import { forgetGalleryProject } from "./gallery.mjs";

export const ACTIVE_REFERRAL_REASON = "referral reward: someone you referred got a project approved";

const SCHEMA = `${REVIEW_SCHEMA}
CREATE TABLE IF NOT EXISTS admin_log (
  id bigserial PRIMARY KEY,
  actor_slack_id text NOT NULL,
  actor_name text NOT NULL,
  action text NOT NULL,
  target text NOT NULL,
  user_slack_id text,
  details jsonb NOT NULL DEFAULT '{}',
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS admin_log_at ON admin_log (at DESC);
CREATE INDEX IF NOT EXISTS admin_log_user ON admin_log (user_slack_id, at DESC);
CREATE INDEX IF NOT EXISTS admin_log_target ON admin_log (target, at DESC);
CREATE INDEX IF NOT EXISTS rsvps_at ON rsvps (at);
CREATE INDEX IF NOT EXISTS orders_status_created ON orders (status, created_at);
CREATE INDEX IF NOT EXISTS projects_submitted ON projects (submitted_at);
CREATE INDEX IF NOT EXISTS project_reviews_created ON project_reviews (created_at);
CREATE INDEX IF NOT EXISTS project_reviews_dm_failed ON project_reviews (created_at) WHERE dm_status = 'failed';
UPDATE shell_adjustments SET reason = '${ACTIVE_REFERRAL_REASON}' WHERE kind = 'referral_reward' AND ref IS NOT NULL AND ref NOT LIKE 'referral-passive:%' AND reason <> '${ACTIVE_REFERRAL_REASON}';
`;

export const PAGE_SIZE = 50;
export const PROJECT_STATUSES = ["building", "submitted", "changes", "approved", "rejected"];
export const ORDER_STATUSES = ["pending", "fulfilled", "cancelled", "rejected"];
export const CHECKLIST_SIZE = 16;
export const CLAIM_MINUTES = 30;
export const MAX_HOURS = 1000;
const QUEUE_SCAN = 2000;

const ORDER_ACTIONS = {
  fulfil: { from: ["pending"], to: "fulfilled" },
  reject: { from: ["pending", "fulfilled"], to: "rejected", reason: true },
  cancel: { from: ["pending", "fulfilled"], to: "cancelled" },
  reopen: { from: ["fulfilled", "rejected", "cancelled"], to: "pending" },
};
const ORDER_DM = new Set(["fulfil", "reject", "cancel"]);
export const FULFILMENT_NOTE_MAX = 2000;
export const BAN_REASON_MAX = 500;
const bannedOf = (column) => `EXISTS (SELECT 1 FROM bans b WHERE b.slack_id = ${column} AND b.lifted_at IS NULL)`;

const SPENDING = new Set(["pending", "fulfilled"]);
export const SAME_REVIEWER_BOTH_STAGES = true;
export const QUEUE_TABS = ["t1", "t2", "changes", "approved", "rejected", "all"];

const QUEUE_FILTERS = {
  t1: "p.status = 'submitted' AND coalesce(p.review_stage, 't1') = 't1'",
  t2: "p.status = 'submitted' AND p.review_stage = 't2'",
  changes: "p.status = 'changes'",
  approved: "p.status = 'approved'",
  rejected: "p.status = 'rejected'",
  all: "p.status <> 'building'",
};

const STAGE_DECISIONS = {
  t1: ["approved", "changes", "rejected"],
  t2: ["approved", "returned", "changes", "rejected"],
  approved: ["reverted"],
};

const TRANSITIONS = {
  "t1:approved": { status: "submitted", stage: "t2" },
  "t1:changes": { status: "changes", stage: null },
  "t1:rejected": { status: "rejected", stage: null },
  "t2:approved": { status: "approved", stage: null },
  "t2:returned": { status: "submitted", stage: "t1" },
  "t2:changes": { status: "changes", stage: null },
  "t2:rejected": { status: "rejected", stage: null },
  "approved:reverted": { status: "submitted", stage: "t2" },
};
const CLAIM_MS = CLAIM_MINUTES * 60_000;

const hours = (value) => Math.round(Number(value) * 100) / 100;
const iso = (value) => (value ? value.toISOString() : null);
const like = (q) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
const own = (table, key, fallback) => (typeof key === "string" && Object.hasOwn(table, key) ? table[key] : fallback);
const NON_OWNER_DAILY_GRANT = 200;
const ownerIds = () =>
  new Set(
    (process.env.ADMIN_SLACK_IDS ?? "")
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean),
  );
const isSeeded = (slackId) => /^UFAKE/.test(slackId ?? "");
const seededInProduction = (slackId) => process.env.NODE_ENV === "production" && isSeeded(slackId);
const toUser = (slackId, name) => ({ slackId, name: name ?? null });
const HOURS_SLACK = 0.05;
export const IDENTITY_BLOCKED = "blocked by the maker's identity checks, an admin can see why";
const IDENTITY_REASON = /identity|birthday|eligib|under 13|over 18|\bage\b|verif|\[redacted\]/i;
const IDENTITY_FIELD_NAME = new RegExp(`(?<!\\w)(?:${Object.values(IDENTITY_FIELDS).map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(?!\\w)`);
const identityClause = (text) => IDENTITY_REASON.test(text) || IDENTITY_FIELD_NAME.test(text);
const AGE_REASON = /over 18 at review/;
const PUSH_PREFIX = /^((?:attempt \d+ failed, retrying: |gave up after \d+ attempts: )?(?:not ready for Unified: )?)([\s\S]*)$/;
const keepsApprovedVersion = (saved) => Boolean(saved) && typeof saved === "object" && REVIEWED_FIELDS.every((field) => Object.hasOwn(saved, field));

const PROJECT_SELECT = `SELECT p.*, s.name AS user_name, rv.name AS reviewer_name, cl.name AS claimer_name, ch.title AS challenge_title, ch.starts_at AS challenge_starts_at, ch.ends_at AS challenge_ends_at, ${bannedOf("p.slack_id")} AS user_banned
  FROM projects p
  LEFT JOIN challenges ch ON ch.slug = p.challenge_slug
  LEFT JOIN rsvps s ON s.slack_id = p.slack_id
  LEFT JOIN rsvps rv ON rv.slack_id = p.reviewer_slack_id
  LEFT JOIN rsvps cl ON cl.slack_id = p.review_claimed_by`;

function claimOf(r) {
  if (!r.review_claimed_by) return null;
  const at = r.review_claimed_at;
  return { ...toUser(r.review_claimed_by, r.claimer_name), at: iso(at), active: Boolean(at) && Date.now() - at.getTime() < CLAIM_MS };
}

const toProject = (r) => ({
  id: String(r.id),
  name: r.name,
  description: r.description,
  codeUrl: r.code_url,
  demoUrl: r.demo_url,
  hackatimeProjects: r.hackatime_projects,
  status: r.status,
  reviewStage: r.status === "submitted" ? r.review_stage ?? "t1" : null,
  approvedHours: hours(r.approved_hours),
  approvedShells: hours(r.approved_shells ?? 0),
  baselineShells: hours(r.baseline_shells ?? 0),
  shellRate: r.shell_rate === null || r.shell_rate === undefined ? null : Number(r.shell_rate),
  trackedHours: r.tracked_hours === null || r.tracked_hours === undefined ? null : hours(r.tracked_hours),
  usedAi: typeof r.used_ai === "boolean" ? r.used_ai : null,
  screenshotUrl: r.screenshot_url ?? "",
  aiUsage: r.ai_usage ?? "",
  makerNote: r.maker_note ?? "",
  isUpdate: r.is_update === true,
  updates: Math.max(0, (r.cycle ?? 1) - 1),
  updateNote: r.update_note ?? "",
  baselineHours: hours(r.baseline_hours ?? 0),
  trackedBaseline: hours(r.tracked_baseline ?? 0),
  pinnedSha: r.pinned_sha ?? null,
  pinnedUrl: r.pinned_url ?? null,
  pinnedBranch: r.pinned_branch ?? null,
  pinnedAt: iso(r.pinned_at),
  repoCheck: r.repo_check ?? null,
  claimedHours: r.claimed_hours === null || r.claimed_hours === undefined ? null : hours(r.claimed_hours),
  fastPass: isFastPass(r.claimed_hours),
  challengeMultiplier: r.challenge_multiplier === null || r.challenge_multiplier === undefined ? null : Number(r.challenge_multiplier),
  challenge: r.challenge_slug ? { slug: r.challenge_slug, title: r.challenge_title ?? r.challenge_slug, startsAt: iso(r.challenge_starts_at), endsAt: iso(r.challenge_ends_at), multiplier: r.challenge_multiplier === null || r.challenge_multiplier === undefined ? null : Number(r.challenge_multiplier) } : null,
  userBanned: r.user_banned === true,
  submittedAt: iso(r.submitted_at),
  reviewedAt: iso(r.reviewed_at),
  reviewer: r.reviewer_slack_id ? toUser(r.reviewer_slack_id, r.reviewer_name) : null,
  claim: claimOf(r),
  createdAt: iso(r.created_at),
  updatedAt: iso(r.updated_at),
  user: toUser(r.slack_id, r.user_name),
});

const toOrder = (r) => ({
  id: String(r.id),
  prize: r.prize,
  prizeName: r.prize_name,
  quantity: r.quantity,
  shells: hours(r.hours),
  rate: r.rate === null || r.rate === undefined ? null : Number(r.rate),
  valueCents: r.value_cents ?? null,
  status: r.status,
  statusNote: r.status_note ?? "",
  dm: r.dm_status ? { status: r.dm_status, detail: r.dm_detail } : null,
  hasFulfilmentNote: Boolean(r.fulfilment_sealed),
  userBanned: r.user_banned === true,
  createdAt: iso(r.created_at),
  user: toUser(r.slack_id, r.user_name),
});

const toLog = (r) => ({
  id: String(r.id),
  actor: toUser(r.actor_slack_id, r.actor_name),
  action: r.action,
  target: r.target,
  user: r.user_slack_id ? toUser(r.user_slack_id, r.user_name) : null,
  details: r.details ?? {},
  at: iso(r.at),
});

const toReview = (r) => ({
  id: String(r.id),
  stage: r.stage,
  decision: r.decision,
  reviewer: toUser(r.reviewer_slack_id, r.reviewer_name),
  trackedHours: r.tracked_hours === null ? null : hours(r.tracked_hours),
  approvedHours: r.approved_hours === null ? null : hours(r.approved_hours),
  checklist: r.checklist ?? {},
  cycle: r.cycle ?? 1,
  previousHours: r.previous_hours === null || r.previous_hours === undefined ? null : hours(r.previous_hours),
  updateNote: r.update_note ?? "",
  hackatimeRanges: r.hackatime_ranges,
  hackatimeUserId: r.hackatime_user_id,
  queuedSince: iso(r.queued_since),
  technicalNotes: r.technical_notes,
  justification: r.justification,
  deflationReason: r.deflation_reason,
  duplicateJustification: r.duplicate_justification,
  ageJustification: r.age_justification,
  additionalJustification: r.additional_justification,
  noteToMaker: r.note_to_maker,
  internalNote: r.internal_note,
  snapshot: r.snapshot ?? {},
  dm: r.dm_status ? { status: r.dm_status, detail: r.dm_detail } : null,
  createdAt: iso(r.created_at),
});

async function unifiedStep(client, step) {
  await client.query("SAVEPOINT unified_step");
  const done = await step();
  await client.query(done ? "RELEASE SAVEPOINT unified_step" : "ROLLBACK TO SAVEPOINT unified_step");
}

const withoutPayload = (push) => {
  if (!push) return null;
  const { payload, ...rest } = push;
  return rest;
};

export function pushForViewer(push, role) {
  const rest = withoutPayload(push);
  if (!rest) return null;
  const error = String(rest.lastError ?? "");
  const needsAgeJustification = AGE_REASON.test(error);
  if (role === "admin") return { ...rest, identityBlocked: identityClause(error), needsAgeJustification };
  const [, prefix = "", body = error] = error.match(PUSH_PREFIX) ?? [];
  const parts = body.split("; ").reduce((out, part) => (out.length && /^they /.test(part) ? [...out.slice(0, -1), `${out.at(-1)}; ${part}`] : [...out, part]), []);
  const kept = parts.filter((part) => !identityClause(part));
  const identityBlocked = kept.length !== parts.length;
  return { ...rest, lastError: identityBlocked ? `${prefix}${[...kept, IDENTITY_BLOCKED].join("; ")}` : rest.lastError, identityBlocked, needsAgeJustification };
}

export function trackedHoursCap(project, hackatime) {
  if (hackatime?.status !== "ok" || typeof hackatime.totalSeconds !== "number") return null;
  return hours(Math.max(0, hackatime.totalSeconds / 3600 - (project.isUpdate ? project.trackedBaseline : 0)));
}

async function notifyMaker(db, review, message) {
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

async function countryMismatch(order) {
  if (!order.ship_country) return false;
  const current = (await identityFor(order.slack_id).catch(() => null))?.country;
  return Boolean(current) && current.trim().toLowerCase() !== order.ship_country.trim().toLowerCase();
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

async function grantPassiveSafely(client, referredSlackId, actor) {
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

async function writeLog(client, actor, action, target, userSlackId, details) {
  await client.query(
    "INSERT INTO admin_log (actor_slack_id, actor_name, action, target, user_slack_id, details) VALUES ($1, $2, $3, $4, $5, $6)",
    [actor.slackId, actor.name, action, target, userSlackId, JSON.stringify(details)],
  );
}

function page(offset) {
  const n = Number(offset);
  return Number.isInteger(n) && n >= 0 && n <= 1_000_000 ? n : 0;
}

const REFERRED_HOURS = "WITH approved AS (SELECT slack_id, sum(approved_hours) AS hours FROM projects WHERE status = 'approved' OR is_update GROUP BY slack_id)";

const flag = (code, level, title, meaning, action, extra = {}) => ({ code, level, title, meaning, action, ...extra });

function relatedProjects(project, all) {
  const code = normaliseRepoUrl(project.codeUrl);
  const names = new Set(project.hackatimeProjects.map((n) => n.toLowerCase()));
  const sameRepo = [];
  const sharedHackatime = [];
  for (const other of all) {
    if (other.id === project.id) continue;
    const ref = { id: other.id, name: other.name, status: other.status, approvedHours: other.approvedHours, sameMaker: other.slackId === project.user.slackId };
    if ((code && normaliseRepoUrl(other.codeUrl) === code) || (project.pinnedSha && other.pinnedSha === project.pinnedSha)) sameRepo.push(ref);
    if (other.slackId === project.user.slackId && other.hackatimeProjects.some((n) => names.has(n.toLowerCase()))) sharedHackatime.push(ref);
  }
  return { sameRepo, sharedHackatime };
}

export function databaseFlags(project, related, viewer) {
  const flags = [];
  if (viewer && viewer === project.user.slackId) {
    flags.push(
      ownerIds().has(viewer)
        ? flag("SELF_REVIEW", "warning", "This is your own project", "You're an owner, so you can review it. The decision is logged as a self review.", "Review it as strictly as anyone else's.")
        : flag("SELF_REVIEW", "blocking", "This is your own project", "Only owners can review their own work.", "Leave it for another reviewer."),
    );
  }
  if (!project.codeUrl) flags.push(flag("NO_CODE_URL", "blocking", "No code URL", "The project has no repository link.", "Request changes: the maker needs to add a public repo."));
  if (!project.demoUrl) flags.push(flag("NO_DEMO_URL", "blocking", "No playable URL", "There's nothing for anyone to try.", "Request changes: ask for a package, a release build or a hosted demo."));
  const screenshot = screenshotUrlProblem(project.screenshotUrl);
  if (screenshot) flags.push(flag("SCREENSHOT", "blocking", "Screenshot isn't usable", `The ${screenshot}.`, "Request changes: Unified needs a still png, jpg or webp image at a public https URL."));
  if (!project.description) flags.push(flag("NO_DESCRIPTION", "warning", "No description", "The project doesn't say what it does.", "Request changes if you can't tell what to test."));
  if (project.isUpdate) {
    flags.push(
      flag(
        "UPDATE",
        "warning",
        `Update to a project approved for ${project.baselineHours}h`,
        project.updateNote || "The maker didn't say what changed.",
        "Approve only the new work, tracked after the previous approval. Request changes if there is no real progress.",
      ),
    );
  }
  if ((project.status === "submitted" || project.status === "approved") && !project.pinnedSha) {
    flags.push(flag("NO_PINNED_COMMIT", "warning", "Reviewed commit not pinned", "The code host's API didn't answer when this shipped, so no commit was recorded.", "Note the head commit you reviewed in the technical notes, and check the history by hand."));
  }
  if (project.repoCheck?.unavailable && project.repoCheck.state === "ok") {
    flags.push(flag("SHIP_CHECKS_PARTIAL", "warning", "Licence or README not verified at ship", "The code host answered only partly, so the licence and README checks didn't all run.", "Check the licence file and the README by hand."));
  } else if (project.repoCheck?.unavailable) {
    flags.push(flag("SHIP_CHECKS_SKIPPED", "warning", "Ship checks skipped", "The code host's API wasn't available when this shipped, so the public repo, licence and README weren't verified.", "Check that the repo is public, licensed and has a README."));
  }
  if (!project.hackatimeProjects.length) flags.push(flag("NO_HACKATIME", "warning", "No Hackatime projects", "Hours can't be matched to tracked time.", "Ask which Hackatime project tracked this work."));
  if (project.usedAi === true) {
    flags.push(flag("AI_DECLARED", "warning", "Maker declared AI use", project.aiUsage || "They didn't say how.", "Time Hackatime marks as AI coding counts at a third at most. Check the commits for one-prompt output."));
  } else if (project.usedAi === null) {
    flags.push(flag("AI_UNDECLARED", "warning", "AI use not declared", "The maker hasn't answered the AI question for this project.", "Ask before T2 sets the hours."));
  }
  const others = related.sameRepo.filter((r) => !r.sameMaker);
  const mine = related.sameRepo.filter((r) => r.sameMaker);
  if (others.length) {
    flags.push(
      flag("DUPLICATE_CODE_URL", "blocking", `Another maker shipped this repo (#${others.map((r) => r.id).join(", #")})`, "Two makers point at the same code. It's either a team project or a copy.", "Confirm it's a team project and approve only this maker's part with a duplicate justification, otherwise reject.", { duplicate: true, related: others }),
    );
  }
  if (mine.length) {
    const approved = mine.find((r) => r.status === "approved");
    flags.push(
      flag(
        "DUPLICATE_CODE_URL_SELF",
        approved ? "warning" : "blocking",
        approved ? `Update of #${approved.id}` : `Same repo as #${mine.map((r) => r.id).join(", #")}`,
        approved ? `#${approved.id} was already approved for ${approved.approvedHours}h with this repo.` : "The maker has another project with the same repo.",
        approved ? "Approve only the new work and write a duplicate justification with the hours approved before." : "Make sure the hours aren't counted twice.",
        { duplicate: true, related: mine },
      ),
    );
  }
  if (related.sharedHackatime.length) {
    flags.push(
      flag("SHARED_HACKATIME", "warning", `Hackatime project shared with #${related.sharedHackatime.map((r) => r.id).join(", #")}`, "The same tracked time may be claimed twice.", "Check the date ranges don't overlap, or justify the split.", { duplicate: true, related: related.sharedHackatime }),
    );
  }
  return flags;
}

function updateOf(related) {
  return related.sameRepo.find((r) => r.sameMaker && r.status === "approved") ?? related.sharedHackatime.find((r) => r.status === "approved") ?? null;
}

function text(value, max, label, { required = false, min = 0 } = {}) {
  const clean = typeof value === "string" ? value.trim() : "";
  if (required && !clean) throw new StoreError(400, `${label} is required`);
  if (clean && clean.length < min) throw new StoreError(400, `${label} must be at least ${min} characters`);
  if (clean.length > max) throw new StoreError(400, `${label} must be at most ${max} characters`);
  return clean;
}

function hoursInput(value, label) {
  const n = typeof value === "string" && value.trim() ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0 || n > MAX_HOURS) throw new StoreError(400, `${label} must be a number from 0 to ${MAX_HOURS}`);
  return hours(n);
}

function checklistInput(value) {
  const out = {};
  for (let i = 1; i <= CHECKLIST_SIZE; i++) out[i] = Boolean(value && typeof value === "object" && value[i] === true);
  return out;
}

async function challengeOutstanding(client, projectId) {
  const { rows } = await client.query(
    "SELECT coalesce(sum(amount), 0) AS n FROM shell_adjustments WHERE (kind = 'challenge' AND ref LIKE $1) OR (kind = 'correction' AND ref LIKE $2)",
    [`${projectId}:%`, `challenge-revert:${projectId}:%`],
  );
  return Math.max(0, hours(rows[0].n));
}

class AdminStore {
  ready = null;

  async db() {
    const pool = await appStore.db();
    this.ready ??= Promise.all([identityStore.db(), hackatimeStore.db()])
      .then(() => pool.query(SCHEMA))
      .then(() => {})
      .catch((err) => {
        this.ready = null;
        throw err;
      });
    await this.ready;
    return pool;
  }

  async log(actor, action, target, userSlackId, details) {
    await writeLog(await this.db(), actor, action, target, userSlackId, details);
  }

  async transaction(fn) {
    const client = await (await this.db()).connect();
    try {
      await client.query("BEGIN");
      const out = await fn(client);
      await client.query("COMMIT");
      return out;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  async allProjects(db) {
    const { rows } = await db.query("SELECT id, slack_id, name, code_url, hackatime_projects, status, approved_hours, pinned_sha FROM projects WHERE status <> 'building'");
    return rows.map((r) => ({
      id: String(r.id),
      slackId: r.slack_id,
      name: r.name,
      codeUrl: r.code_url,
      hackatimeProjects: r.hackatime_projects,
      status: r.status,
      approvedHours: hours(r.approved_hours),
      pinnedSha: r.pinned_sha,
    }));
  }

  async badges() {
    const { rows } = await (await this.db()).query(
      `SELECT (SELECT count(*)::int FROM projects WHERE status = 'submitted') AS review,
        (SELECT count(*)::int FROM orders WHERE status = 'pending') AS orders`,
    );
    return rows[0];
  }

  async listProjects({ status, q, offset }) {
    const where = [];
    const params = [];
    if (status) {
      params.push(status);
      where.push(`p.status = $${params.length}`);
    }
    if (q) {
      params.push(like(q));
      const n = params.length;
      where.push(`(p.name ILIKE $${n} OR p.description ILIKE $${n} OR p.slack_id ILIKE $${n} OR s.name ILIKE $${n} OR p.code_url ILIKE $${n} OR p.id::text = $${n + 1})`);
      params.push(q);
    }
    const filter = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const order = status === "submitted" ? "coalesce(p.submitted_at, p.updated_at) ASC, p.id ASC" : "p.updated_at DESC, p.id DESC";
    const db = await this.db();
    const [rows, total] = await Promise.all([
      db.query(`${PROJECT_SELECT} ${filter} ORDER BY ${order} LIMIT ${PAGE_SIZE} OFFSET ${page(offset)}`, params),
      db.query(`SELECT count(*)::int AS n FROM projects p LEFT JOIN rsvps s ON s.slack_id = p.slack_id ${filter}`, params),
    ]);
    return { projects: rows.rows.map(toProject), total: total.rows[0].n, pageSize: PAGE_SIZE };
  }

  async reviewQueue(viewer, { tab, q, flagged, unclaimed, dm, offset }) {
    const db = await this.db();
    const params = [];
    const where = [own(QUEUE_FILTERS, tab, QUEUE_FILTERS.t1)];
    if (q) {
      params.push(like(q));
      const n = params.length;
      where.push(`(p.name ILIKE $${n} OR p.slack_id ILIKE $${n} OR s.name ILIKE $${n} OR p.code_url ILIKE $${n} OR p.id::text = $${n + 1})`);
      params.push(q);
    }
    if (dm === "failed") where.push("EXISTS (SELECT 1 FROM project_reviews pr WHERE pr.project_id = p.id AND pr.dm_status = 'failed' AND pr.created_at > now() - interval '30 days')");
    const order = tab === "t1" || tab === "t2" ? QUEUE_ORDER : "coalesce(p.reviewed_at, p.updated_at) DESC, p.id DESC";
    const start = page(offset);
    const needsAll = flagged || unclaimed;
    const [rows, total, counts, all] = await Promise.all([
      db.query(`${PROJECT_SELECT} WHERE ${where.join(" AND ")} ORDER BY ${order} ${needsAll ? `LIMIT ${QUEUE_SCAN}` : `LIMIT ${PAGE_SIZE} OFFSET ${start}`}`, params),
      needsAll ? null : db.query(`SELECT count(*)::int AS n FROM projects p LEFT JOIN rsvps s ON s.slack_id = p.slack_id WHERE ${where.join(" AND ")}`, params),
      db.query(
        `SELECT CASE WHEN status = 'submitted' THEN coalesce(review_stage, 't1') ELSE status END AS tab, count(*)::int AS n
         FROM projects WHERE status <> 'building' GROUP BY 1`,
      ),
      this.allProjects(db),
    ]);
    const failedDms = rows.rows.length
      ? await db.query(
          "SELECT DISTINCT project_id FROM project_reviews WHERE dm_status = 'failed' AND created_at > now() - interval '30 days' AND project_id = ANY($1::bigint[])",
          [rows.rows.map((r) => r.id)],
        )
      : { rows: [] };
    const dmFailed = new Set(failedDms.rows.map((r) => String(r.project_id)));
    const projects = rows.rows.map((r) => {
      const project = toProject(r);
      const related = relatedProjects(project, all);
      const evidence = cachedEvidence(project);
      const flags = [...databaseFlags(project, related, viewer), ...evidenceFlags(project, evidence, { eventStart: hackatimeStartDate() })];
      const update = updateOf(related);
      return { ...project, flags: flags.map(({ code, level, title }) => ({ code, level, title })), evidenceChecked: Boolean(evidence), updateOf: update ? update.id : null, dmFailed: dmFailed.has(project.id) };
    });
    const filtered = needsAll ? projects.filter((p) => (!flagged || p.flags.length) && (!unclaimed || !p.claim?.active || p.claim.slackId === viewer)) : projects;
    const tally = Object.fromEntries(counts.rows.map((r) => [r.tab, r.n]));
    const tabs = Object.fromEntries(QUEUE_TABS.filter((key) => key !== "all").map((key) => [key, tally[key] ?? 0]));
    tabs.all = Object.values(tally).reduce((sum, n) => sum + n, 0);
    return {
      projects: needsAll ? filtered.slice(start, start + PAGE_SIZE) : filtered,
      total: needsAll ? filtered.length : total.rows[0].n,
      pageSize: PAGE_SIZE,
      counts: tabs,
    };
  }

  async queueStatus(slackId) {
    const db = await this.db();
    const [mine, length, gaps] = await Promise.all([
      db.query(
        `SELECT id, stage, position::int FROM (
           SELECT p.id, p.slack_id, coalesce(p.review_stage, 't1') AS stage, row_number() OVER (PARTITION BY coalesce(p.review_stage, 't1') ORDER BY ${QUEUE_ORDER}) AS position
           FROM projects p WHERE p.status = 'submitted'
         ) q WHERE q.slack_id = $1`,
        [slackId],
      ),
      db.query("SELECT count(*)::int AS n FROM projects WHERE status = 'submitted'"),
      db.query(
        `SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY gap) AS median, count(*)::int AS n FROM (
           SELECT extract(epoch FROM (created_at - lag(created_at) OVER (PARTITION BY reviewer_slack_id ORDER BY created_at))) / 60 AS gap
           FROM project_reviews WHERE created_at > now() - interval '7 days' AND decision IN ('approved', 'changes', 'rejected', 'returned')
         ) g WHERE gap >= 0.5 AND gap <= $1`,
        [REVIEW_GAP_MAX_MINUTES],
      ),
    ]);
    const perReview = perReviewMinutes(gaps.rows[0].median === null ? null : Number(gaps.rows[0].median), gaps.rows[0].n);
    return {
      projects: Object.fromEntries(mine.rows.map((r) => [String(r.id), { stage: r.stage, position: r.position, waitMinutes: waitMinutes({ stage: r.stage, position: r.position, perReview }) }])),
      queue: { length: length.rows[0].n, busy: length.rows[0].n >= BUSY_QUEUE_LENGTH, perReviewMinutes: perReview },
    };
  }

  async claimNext(actor, stage) {
    if (stage !== "t1" && stage !== "t2") throw new StoreError(400, "pick T1 or T2");
    const blockT1Approver = stage === "t2" && !SAME_REVIEWER_BOTH_STAGES;
    const { rows } = await (await this.db()).query(
      `UPDATE projects SET review_claimed_by = $1, review_claimed_at = now()
       WHERE id = (
         SELECT p.id FROM projects p
         WHERE ${QUEUE_FILTERS[stage]} AND p.slack_id <> $1
           AND (p.review_claimed_by IS NULL OR p.review_claimed_by = $1 OR p.review_claimed_at < now() - make_interval(mins => $2))
           AND (NOT $3 OR NOT EXISTS (SELECT 1 FROM project_reviews r WHERE r.project_id = p.id AND r.stage = 't1' AND r.decision = 'approved' AND r.reviewer_slack_id = $1))
         ORDER BY ${QUEUE_ORDER}
         LIMIT 1
         FOR UPDATE SKIP LOCKED
       )
       RETURNING id`,
      [actor.slackId, CLAIM_MINUTES, blockT1Approver],
    );
    return { id: rows[0] ? String(rows[0].id) : null };
  }

  async reviewDetail(viewer, id, { role = null } = {}) {
    const db = await this.db();
    const admin = role === "admin";
    const [found, history, all] = await Promise.all([
      db.query(`${PROJECT_SELECT} WHERE p.id = $1`, [id]),
      db.query(
        `SELECT r.*, s.name AS reviewer_name FROM project_reviews r LEFT JOIN rsvps s ON s.slack_id = r.reviewer_slack_id
         WHERE r.project_id = $1 ORDER BY r.created_at DESC, r.id DESC`,
        [id],
      ),
      this.allProjects(db),
    ]);
    if (!found.rows[0] || (found.rows[0].status === "building" && !admin)) throw new StoreError(404, "project not found");
    const project = toProject(found.rows[0]);
    const related = relatedProjects(project, all);
    const stage = project.status === "submitted" ? project.reviewStage : null;
    const [maker, makerProjects, queue, total, unified] = await Promise.all([
      db.query("SELECT at FROM rsvps WHERE slack_id = $1", [project.user.slackId]),
      db.query("SELECT id, name, status, approved_hours, reviewed_at FROM projects WHERE slack_id = $1 AND id <> $2 AND ($3 OR status <> 'building') ORDER BY created_at DESC LIMIT 50", [project.user.slackId, id, admin]),
      stage
        ? db.query(
            `SELECT position::int, prev, next FROM (
               SELECT p.id, row_number() OVER w AS position, lag(p.id) OVER w AS prev, lead(p.id) OVER w AS next
               FROM projects p WHERE ${QUEUE_FILTERS[stage]}
               WINDOW w AS (ORDER BY ${QUEUE_ORDER})
             ) q WHERE q.id = $1`,
            [id],
          )
        : null,
      db.query(`SELECT count(*)::int AS n FROM projects p WHERE ${QUEUE_FILTERS[stage ?? "t1"]}`),
      unifiedPushFor(id).catch(() => null),
    ]);
    const balance = await balanceWith(db, project.user.slackId);
    const spot = queue?.rows[0];
    const update = updateOf(related);
    const reviews = history.rows.map(toReview);
    const promotion = reviews.find((r) => r.stage === "t1" && r.decision === "approved") ?? null;
    return {
      project,
      history: reviews,
      promotion,
      flags: databaseFlags(project, related, viewer),
      related,
      updateOf: update,
      maker: {
        ...project.user,
        joinedAt: iso(maker.rows[0]?.at),
        balance,
        projects: makerProjects.rows.map((r) => ({ id: String(r.id), name: r.name, status: r.status, approvedHours: hours(r.approved_hours), reviewedAt: iso(r.reviewed_at) })),
      },
      queue: { stage, position: spot?.position ?? null, total: total.rows[0].n, prev: spot?.prev ? String(spot.prev) : null, next: spot?.next ? String(spot.next) : null },
      unified: pushForViewer(unified, role),
      config: {
        eventStart: hackatimeStartDate(),
        claimMinutes: CLAIM_MINUTES,
        viewer,
        sameReviewerBothStages: SAME_REVIEWER_BOTH_STAGES,
      },
    };
  }

  async projectForEvidence(id, { unshipped = false } = {}) {
    const { rows } = await (await this.db()).query(`${PROJECT_SELECT} WHERE p.id = $1`, [id]);
    if (!rows[0] || (rows[0].status === "building" && !unshipped)) throw new StoreError(404, "project not found");
    return toProject(rows[0]);
  }

  async t1Approver(db, id) {
    const { rows } = await db.query(
      "SELECT reviewer_slack_id FROM project_reviews WHERE project_id = $1 AND stage = 't1' AND decision = 'approved' ORDER BY created_at DESC, id DESC LIMIT 1",
      [id],
    );
    return rows[0]?.reviewer_slack_id ?? null;
  }

  async claim(actor, id, { takeover = false, release = false } = {}) {
    const db = await this.db();
    if (release) {
      await db.query("UPDATE projects SET review_claimed_by = NULL, review_claimed_at = NULL WHERE id = $1 AND review_claimed_by = $2", [id, actor.slackId]);
      return { claim: null };
    }
    const before = await db.query(`${PROJECT_SELECT} WHERE p.id = $1`, [id]);
    if (!before.rows[0] || (before.rows[0].status === "building" && actor.role !== "admin")) throw new StoreError(404, "project not found");
    const current = toProject(before.rows[0]);
    if (current.status !== "submitted") return { claim: current.claim };
    if (current.user.slackId === actor.slackId && !ownerIds().has(actor.slackId)) throw new StoreError(409, "only owners can review their own project");
    if (current.reviewStage === "t2" && !SAME_REVIEWER_BOTH_STAGES && (await this.t1Approver(db, id)) === actor.slackId) {
      throw new StoreError(409, "you approved this in T1, so someone else has to do T2");
    }
    const { rows } = await db.query(
      `UPDATE projects SET review_claimed_by = $2, review_claimed_at = now()
       WHERE id = $1 AND status = 'submitted'
         AND (review_claimed_by IS NULL OR review_claimed_by = $2 OR review_claimed_at < now() - make_interval(mins => $3) OR $4)
       RETURNING review_claimed_by, review_claimed_at`,
      [id, actor.slackId, CLAIM_MINUTES, takeover],
    );
    if (!rows[0]) {
      const holder = current.claim;
      throw new StoreError(409, `${holder?.name ?? holder?.slackId ?? "another admin"} is reviewing this`);
    }
    if (takeover && current.claim?.active && current.claim.slackId !== actor.slackId) {
      await writeLog(db, actor, "review.takeover", `project:${id}`, current.user.slackId, { project: current.name, stage: current.reviewStage, from: current.claim.slackId });
    }
    return { claim: { slackId: actor.slackId, name: actor.name, at: iso(rows[0].review_claimed_at), active: true } };
  }

  async allowReship(actor, id) {
    if (actor.role !== "admin") throw new StoreError(403, "only admins can let a rejected project be shipped again");
    return this.transaction(async (client) => {
      const found = await client.query("SELECT slack_id, name, status FROM projects WHERE id = $1 FOR UPDATE", [id]);
      const row = found.rows[0];
      if (!row) throw new StoreError(404, "project not found");
      if (row.status !== "rejected") throw new StoreError(409, "only a rejected project can be opened up again");
      await client.query(
        "UPDATE projects SET status = 'changes', review_stage = NULL, review_claimed_by = NULL, review_claimed_at = NULL, updated_at = now() WHERE id = $1",
        [id],
      );
      await writeLog(client, actor, "review.allow_reship", `project:${id}`, row.slack_id, { project: row.name });
      return { status: "changes" };
    });
  }

  async nextForReview(db, viewer, skip, stage) {
    const { rows } = await db.query(
      `SELECT p.id FROM projects p
       WHERE ${QUEUE_FILTERS[stage]} AND p.id <> $2 AND p.slack_id <> $1
         AND (p.review_claimed_by IS NULL OR p.review_claimed_by = $1 OR p.review_claimed_at < now() - make_interval(mins => $3))
       ORDER BY ${QUEUE_ORDER} LIMIT 1`,
      [viewer, skip, CLAIM_MINUTES],
    );
    return rows[0] ? String(rows[0].id) : null;
  }

  async decide(actor, id, body, { appUrl }) {
    const decision = String(body.decision ?? "");
    const all = await this.allProjects(await this.db());
    let stage = null;
    let fetchedEvidence = null;
    if (decision === "approved") {
      const current = await this.projectForEvidence(id, { unshipped: actor.role === "admin" });
      if (current.status === "submitted" && current.reviewStage === "t2" && current.hackatimeProjects.length) {
        fetchedEvidence = await evidenceFor(current).catch(() => null);
      }
    }
    let challengeUncapped = false;
    let hoursUncapped = false;
    let hoursCappedAtShip = null;
    const result = await this.transaction(async (client) => {
      const found = await client.query("SELECT slack_id, status FROM projects WHERE id = $1", [id]);
      if (!found.rows[0] || (found.rows[0].status === "building" && actor.role !== "admin")) throw new StoreError(404, "project not found");
      const slackId = found.rows[0].slack_id;
      if (slackId === actor.slackId && !ownerIds().has(actor.slackId)) throw new StoreError(409, "only owners can review their own project");
      await lockBalance(client, slackId);
      const locked = await client.query(`${PROJECT_SELECT} WHERE p.id = $1 FOR UPDATE OF p`, [id]);
      const project = toProject(locked.rows[0]);
      const where = project.status === "submitted" ? project.reviewStage : project.status === "approved" ? "approved" : null;
      if (!where) throw new StoreError(409, `a project that is ${project.status} isn't in review`);
      if (body.stage && body.stage !== where) throw new StoreError(409, `this project moved to ${where === "approved" ? "approved" : where.toUpperCase()} since you opened it, reload the page`);
      if (!STAGE_DECISIONS[where].includes(decision)) throw new StoreError(400, `${decision || "that decision"} isn't possible here`);
      const saved = locked.rows[0].approved_snapshot;
      if (project.isUpdate && decision === "rejected" && !keepsApprovedVersion(saved)) {
        throw new StoreError(409, "tty has no copy of the approved version of this update, so rejecting it can't restore it. ask for changes or approve it instead");
      }
      stage = where === "approved" ? "t2" : where;
      if (project.claim?.active && project.claim.slackId !== actor.slackId) {
        throw new StoreError(409, `${project.claim.name ?? project.claim.slackId} is reviewing this. Take it over first.`);
      }
      if (where === "t2" && !SAME_REVIEWER_BOTH_STAGES && (await this.t1Approver(client, id)) === actor.slackId) {
        throw new StoreError(409, "you approved this in T1, so someone else has to do T2");
      }

      const related = relatedProjects(project, all);
      const dismissed = new Set(Array.isArray(body.dismissedFlags) ? body.dismissedFlags.filter((c) => typeof c === "string").slice(0, 50) : []);
      const evidence = cachedEvidence(project) ?? (where === "t2" ? fetchedEvidence : null);
      const flags = [...databaseFlags(project, related, actor.slackId), ...evidenceFlags(project, evidence, { eventStart: hackatimeStartDate() })];
      const checklist = where === "t1" ? checklistInput(body.checklist) : {};
      const noteToMaker = text(body.noteToMaker, 1800, "the note to the maker", { required: decision === "changes" || decision === "rejected" });
      const internalNote = text(body.internalNote, 2000, decision === "reverted" || decision === "returned" ? "a reason" : "the internal note", {
        required: decision === "reverted" || decision === "returned",
      });
      const fields = {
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
        challengeHours: null,
      };

      if (where === "t1" && decision === "approved") {
        const missing = Object.entries(checklist).filter(([, v]) => !v).map(([k]) => k);
        if (missing.length) throw new StoreError(400, `tick every checklist item before approving (missing ${missing.join(", ")})`);
      }

      if (where === "t2" && decision === "approved") {
        fields.trackedHours = hoursInput(body.trackedHours, "tracked hours");
        fields.approvedHours = hoursInput(body.approvedHours, "approved hours");
        if (fields.approvedHours > fields.trackedHours) throw new StoreError(400, "approved hours can't be more than the tracked hours");
        const cap = trackedHoursCap(project, evidence?.hackatime);
        if (cap === null && ownerIds().has(actor.slackId)) {
          hoursUncapped = true;
        } else if (cap === null) {
          if (project.claimedHours === null) throw new StoreError(409, "Hackatime can't confirm the hours for this project, so an owner has to approve it");
          if (fields.trackedHours > project.claimedHours + HOURS_SLACK) {
            throw new StoreError(400, `Hackatime can't confirm the hours right now, so the tracked hours can't be more than the ${project.claimedHours}h it showed when this shipped. an owner has to approve more`);
          }
          hoursCappedAtShip = project.claimedHours;
        } else if (fields.trackedHours > cap + HOURS_SLACK) {
          throw new StoreError(
            400,
            project.isUpdate
              ? `this is an update, so only hours tracked since the last approval count (about ${cap}h on Hackatime). enter the new hours only`
              : `Hackatime shows about ${cap}h for this project, so the tracked hours can't be more than that`,
          );
        }
        fields.hackatimeRanges = text(body.hackatimeRanges, 2000, "the Hackatime ranges", { required: true });
        fields.technicalNotes = text(body.technicalNotes, 2000, "the technical notes", { required: true, min: 40 });
        if (fields.technicalNotes.toLowerCase() === project.description.trim().toLowerCase()) throw new StoreError(400, "the technical notes can't just repeat the description");
        fields.justification = text(body.justification, 2000, "the hours justification", { required: true });
        fields.deflationReason = text(body.deflationReason, 2000, "a deflation reason", { required: fields.trackedHours - fields.approvedHours >= 0.05 });
        const openDuplicate = flags.some((f) => f.duplicate && !dismissed.has(f.code));
        fields.duplicateJustification = text(body.duplicateJustification, 2000, "a duplicate justification", { required: openDuplicate });
        fields.ageJustification = text(body.ageJustification, 2000, "the age justification");
        fields.additionalJustification = text(body.additionalJustification, 2000, "the additional justification");
        fields.hackatimeUserId = text(body.hackatimeUserId, 40, "the Hackatime user ID") || String(evidence?.hackatime?.hackatimeUserId ?? "");
        if (project.challengeMultiplier > 1) {
          fields.challengeHours = body.challengeHours === undefined || body.challengeHours === null ? 0 : hoursInput(body.challengeHours, "challenge hours");
          const windowEvidence = evidence?.hackatime;
          if (fields.challengeHours > 0) {
            if (windowEvidence?.status === "ok" && typeof windowEvidence.challengeSeconds === "number") {
              fields.challengeHours = Math.min(fields.challengeHours, hours(windowEvidence.challengeSeconds / 3600));
            } else {
              challengeUncapped = true;
            }
          }
        }
      }

      if (decision === "reverted") {
        const balance = await balanceWith(client, slackId);
        const bonus = await challengeOutstanding(client, id);
        if (hours(balance.available - project.approvedShells - bonus) < 0) {
          throw new StoreError(409, `reverting takes back ${formatShells(hours(project.approvedShells + bonus))} but the maker only has ${formatShells(balance.available)} unspent`);
        }
      }

      const snapshot = {
        name: project.name,
        codeUrl: project.codeUrl,
        demoUrl: project.demoUrl,
        description: project.description,
        hackatimeProjects: project.hackatimeProjects,
        usedAi: project.usedAi,
        aiUsage: project.aiUsage,
        pinnedSha: project.pinnedSha,
        claimedHours: project.claimedHours,
        challenge: project.challenge,
        challengeHours: fields.challengeHours,
        trackedSeconds: evidence?.hackatime?.status === "ok" ? evidence.hackatime.totalSeconds : null,
        statusBefore: project.status,
        stageBefore: project.reviewStage,
        approvedHoursBefore: project.approvedHours,
        approvedShellsBefore: project.approvedShells,
        shellRate: project.shellRate,
        isUpdate: project.isUpdate,
        baselineHours: project.baselineHours,
        updateNote: project.updateNote,
        evidenceFetchedAt: evidence?.fetchedAt ?? null,
        commitCount: evidence?.repo?.commitCount ?? null,
        firstCommit: evidence?.repo?.firstCommit ?? null,
        lastCommit: evidence?.repo?.lastCommit ?? null,
        readme: evidence?.repo?.readme ? evidence.repo.readme.status === "ok" : null,
        demoStatus: evidence?.demo ? { ok: evidence.demo.ok, status: evidence.demo.status ?? null, error: evidence.demo.error ?? null } : null,
        flags: flags.map((f) => f.code),
        dismissedFlags: [...dismissed],
      };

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
           note_to_maker, internal_note, snapshot, hackatime_user_id, queued_since, cycle, previous_hours, update_note)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22) RETURNING id`,
        [
          id,
          stage,
          actor.slackId,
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
        ],
      );

      let next = TRANSITIONS[`${where}:${decision}`];
      let storedHours = fields.approvedHours ?? 0;
      let storedShells = 0;
      const rate = project.shellRate ?? (await currentRate());
      let trackedBaseline = null;
      let stillUpdate = project.isUpdate;
      let updateRejected = false;
      if (where === "t2" && decision === "approved") {
        const total = evidence?.hackatime?.status === "ok" ? hours(evidence.hackatime.totalSeconds / 3600) : null;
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
      const restored = updateRejected ? REVIEWED_FIELDS : [];
      if (restored.length) {
        await client.query(`UPDATE projects SET ${restored.map((field, i) => `${field} = $${i + 2}`).join(", ")} WHERE id = $1`, [id, ...restored.map((field) => saved[field])]);
      }
      const { rows } = await client.query(
        `UPDATE projects SET status = $2,
           review_stage = $3,
           approved_hours = CASE WHEN $2 = 'approved' THEN $4::numeric WHEN $2 = 'submitted' AND status = 'approved' THEN 0 ELSE approved_hours END,
           approved_shells = CASE WHEN $2 = 'approved' THEN $12::numeric WHEN $2 = 'submitted' AND status = 'approved' THEN 0 ELSE approved_shells END,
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
          actor.slackId,
          decision === "reverted" ? actor.slackId : null,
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
        ...(slackId === actor.slackId && { selfReview: true }),
        ...(noteToMaker && { noteToMaker }),
        ...(internalNote && { note: internalNote }),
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
        galleryChanged: where === "approved" || next.status === "rejected" || updateRejected,
        balance: await balanceWith(client, slackId),
      };
    });
    if (result.galleryChanged) forgetGalleryProject(id);
    const db = await this.db();
    if (stage === "t2" && decision === "approved") {
      kickUnifiedWorker();
      await announceShip(id, { actor, isUpdate: result.isUpdate });
    }
    const dm = NOTIFY.has(`${stage}:${decision}`)
      ? await notifyMaker(db, result, reviewMessage({ decision, project: result.name, approvedShells: result.approvedShells, note: result.noteToMaker, appUrl, isUpdate: result.isUpdate, challengeBonus: result.challengeBonus }))
      : null;
    if (result.referralReward) {
      const reward = result.referralReward;
      await sendMakerDm(reward.slackId, referralMessage({ name: reward.name, amount: reward.amount, appUrl })).catch((err) => console.warn("referral reward DM failed:", err?.message ?? err));
    }
    if (result.passiveReward) await notifyPassiveReward(result.passiveReward, appUrl);
    const updated = await db.query(`${PROJECT_SELECT} WHERE p.id = $1`, [id]);
    return {
      project: toProject(updated.rows[0]),
      approvedShells: result.approvedShells,
      balance: result.balance,
      dm,
      next: decision === "reverted" ? null : await this.nextForReview(db, actor.slackId, id, stage),
    };
  }

  async listOrders({ status, q, offset }) {
    const where = [];
    const params = [];
    if (status) {
      params.push(status);
      where.push(`o.status = $${params.length}`);
    }
    if (q) {
      params.push(like(q));
      const n = params.length;
      where.push(`(o.prize_name ILIKE $${n} OR o.prize ILIKE $${n} OR o.slack_id ILIKE $${n} OR s.name ILIKE $${n} OR o.id::text = $${n + 1})`);
      params.push(q);
    }
    const filter = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const order = status === "pending" ? "o.created_at ASC, o.id ASC" : "o.created_at DESC, o.id DESC";
    const db = await this.db();
    const [rows, total] = await Promise.all([
      db.query(
        `SELECT o.*, s.name AS user_name, ${bannedOf("o.slack_id")} AS user_banned FROM orders o LEFT JOIN rsvps s ON s.slack_id = o.slack_id
         ${filter} ORDER BY ${order} LIMIT ${PAGE_SIZE} OFFSET ${page(offset)}`,
        params,
      ),
      db.query(`SELECT count(*)::int AS n FROM orders o LEFT JOIN rsvps s ON s.slack_id = o.slack_id ${filter}`, params),
    ]);
    return { orders: rows.rows.map(toOrder), total: total.rows[0].n, pageSize: PAGE_SIZE };
  }

  async orderDetail(id, { withSecret = false } = {}) {
    const db = await this.db();
    const found = await db.query(`SELECT o.*, s.name AS user_name, s.at AS joined_at, ${bannedOf("o.slack_id")} AS user_banned FROM orders o LEFT JOIN rsvps s ON s.slack_id = o.slack_id WHERE o.id = $1`, [id]);
    const row = found.rows[0];
    if (!row) throw new StoreError(404, "order not found");
    const [balance, others, activity] = await Promise.all([
      balanceWith(db, row.slack_id),
      db.query("SELECT o.*, s.name AS user_name FROM orders o LEFT JOIN rsvps s ON s.slack_id = o.slack_id WHERE o.slack_id = $1 AND o.id <> $2 ORDER BY o.created_at DESC LIMIT 20", [row.slack_id, id]),
      db.query(
        `SELECT l.*, s.name AS user_name FROM admin_log l LEFT JOIN rsvps s ON s.slack_id = l.user_slack_id
         WHERE l.target = $1 ORDER BY l.at DESC, l.id DESC LIMIT 50`,
        [`order:${id}`],
      ),
    ]);
    return {
      order: { ...toOrder(row), ...(withSecret && { fulfilmentNote: openFulfilment(row) }), shipCountry: row.ship_country ?? null, countryMismatch: await countryMismatch(row) },
      user: { ...toUser(row.slack_id, row.user_name), joinedAt: iso(row.joined_at), banned: row.user_banned === true },
      balance,
      otherOrders: others.rows.map(toOrder),
      activity: activity.rows.map(toLog),
    };
  }

  async decideOrder(actor, id, action, { note = "", fulfilmentNote, appUrl = "" } = {}) {
    const rule = own(ORDER_ACTIONS, action, null);
    if (!rule) throw new StoreError(400, "unknown action");
    const reason = text(note, 1000, "the reason", { required: Boolean(rule.reason) });
    const secret = fulfilmentNote === undefined ? undefined : text(fulfilmentNote, FULFILMENT_NOTE_MAX, "the fulfilment note");
    if (secret && rule.to !== "fulfilled") throw new StoreError(409, "only a fulfilled order can carry a fulfilment note");
    const result = await this.transaction(async (client) => {
      const found = await client.query("SELECT slack_id FROM orders WHERE id = $1", [id]);
      if (!found.rows[0]) throw new StoreError(404, "order not found");
      const slackId = found.rows[0].slack_id;
      if (slackId === actor.slackId) throw new StoreError(409, "you can't change your own order, ask another admin");
      await lockBalance(client, slackId);
      const current = (await client.query("SELECT * FROM orders WHERE id = $1 FOR UPDATE", [id])).rows[0];
      if (!rule.from.includes(current.status)) throw new StoreError(409, `a ${current.status} order can't be changed that way`);
      if (!SPENDING.has(current.status) && SPENDING.has(rule.to)) {
        const balance = await balanceWith(client, slackId);
        const cost = hours(current.hours);
        if (balance.available < cost) throw new StoreError(409, `this order costs ${formatShells(cost)} but the user only has ${formatShells(balance.available)} unspent`);
      }
      const sealed = secret === undefined ? current.fulfilment_sealed : sealFulfilment(id, slackId, secret);
      const { rows } = await client.query("UPDATE orders SET status = $2, status_note = $3, fulfilment_sealed = $4, dm_status = NULL, dm_detail = '' WHERE id = $1 RETURNING *", [
        id,
        rule.to,
        action === "reopen" || action === "fulfil" ? "" : reason,
        sealed,
      ]);
      const name = await client.query("SELECT name FROM rsvps WHERE slack_id = $1", [slackId]);
      await writeLog(client, actor, `order.${action}`, `order:${id}`, slackId, {
        prize: current.prize_name,
        quantity: current.quantity,
        shells: hours(current.hours),
        from: current.status,
        to: rule.to,
        ...(reason && { note: reason }),
        ...(secret !== undefined && { fulfilmentNote: secret ? "set" : "cleared" }),
      });
      return { row: rows[0], userName: name.rows[0]?.name, balance: await balanceWith(client, slackId) };
    });
    let dm = null;
    if (ORDER_DM.has(action)) {
      const order = toOrder({ ...result.row, user_name: result.userName });
      try {
        dm = await sendMakerDm(order.user.slackId, orderMessage({ action, order, note: reason, hasFulfilmentNote: Boolean(result.row.fulfilment_sealed), appUrl: appUrl || "https://tty.hackclub.com" }));
      } catch {
        dm = { status: "failed", detail: "couldn't send the DM" };
      }
      if (dm.status === "failed") console.warn(`order DM for order ${id} failed: ${dm.detail}`);
      await (await this.db())
        .query("UPDATE orders SET dm_status = $2, dm_detail = $3 WHERE id = $1", [id, dm.status, dm.detail])
        .catch((err) => console.error("couldn't record the order DM result:", err?.message ?? err));
      result.row.dm_status = dm.status;
      result.row.dm_detail = dm.detail;
    }
    return { order: { ...toOrder({ ...result.row, user_name: result.userName }), fulfilmentNote: openFulfilment(result.row) }, balance: result.balance, dm };
  }

  async setFulfilmentNote(actor, id, note) {
    const clean = text(note, FULFILMENT_NOTE_MAX, "the fulfilment note");
    return this.transaction(async (client) => {
      const found = (await client.query("SELECT * FROM orders WHERE id = $1 FOR UPDATE", [id])).rows[0];
      if (!found) throw new StoreError(404, "order not found");
      if (found.slack_id === actor.slackId) throw new StoreError(409, "you can't change your own order, ask another admin");
      if (clean && found.status !== "fulfilled") throw new StoreError(409, `a ${found.status} order can't get a note, fulfil it with the note instead`);
      const { rows } = await client.query("UPDATE orders SET fulfilment_sealed = $2 WHERE id = $1 RETURNING *", [id, sealFulfilment(id, found.slack_id, clean)]);
      await writeLog(client, actor, "order.fulfilment", `order:${id}`, found.slack_id, { fulfilmentNote: clean ? "set" : "cleared" });
      return { order: { ...toOrder(rows[0]), fulfilmentNote: openFulfilment(rows[0]) } };
    });
  }

  async listUsers({ q, sort, offset }) {
    const params = [];
    let filter = "";
    if (q) {
      params.push(like(q));
      filter = "WHERE u.slack_id ILIKE $1 OR s.name ILIKE $1";
    }
    const orders = {
      joined: "s.at DESC NULLS LAST, u.slack_id",
      available: "available DESC, u.slack_id",
      approved: "approved DESC, u.slack_id",
      projects: "projects DESC, u.slack_id",
      referrals: "referrals DESC, u.slack_id",
    };
    const base = `WITH u AS (SELECT slack_id FROM rsvps UNION SELECT slack_id FROM projects UNION SELECT slack_id FROM orders),
      p AS (SELECT slack_id, count(*)::int AS projects, coalesce(sum(approved_shells) FILTER (WHERE status = 'approved' OR is_update), 0) AS approved FROM projects GROUP BY slack_id),
      a AS (SELECT slack_id, sum(amount) AS adjustments FROM shell_adjustments GROUP BY slack_id),
      bn AS (SELECT slack_id FROM bans WHERE lifted_at IS NULL),
      fl AS (SELECT slack_id, count(*)::int AS flags FROM user_flags WHERE cleared_at IS NULL GROUP BY slack_id),
      o AS (SELECT slack_id, coalesce(sum(hours) FILTER (WHERE status IN ('pending', 'fulfilled')), 0) AS spent FROM orders GROUP BY slack_id),
      r AS (SELECT referrer_slack_id AS slack_id, count(*)::int AS referrals FROM referrals GROUP BY referrer_slack_id)`;
    const db = await this.db();
    const [rows, total] = await Promise.all([
      db.query(
        `${base}
         SELECT u.slack_id, s.name, s.at, coalesce(p.projects, 0) AS projects, coalesce(p.approved, 0) AS approved,
           coalesce(o.spent, 0) AS spent, coalesce(a.adjustments, 0) AS adjustments, coalesce(p.approved, 0) + coalesce(a.adjustments, 0) - coalesce(o.spent, 0) AS available,
           coalesce(r.referrals, 0) AS referrals, EXISTS (SELECT 1 FROM bn WHERE bn.slack_id = u.slack_id) AS banned, coalesce(fl.flags, 0) AS flags
         FROM u LEFT JOIN rsvps s ON s.slack_id = u.slack_id LEFT JOIN p ON p.slack_id = u.slack_id
           LEFT JOIN o ON o.slack_id = u.slack_id LEFT JOIN r ON r.slack_id = u.slack_id LEFT JOIN a ON a.slack_id = u.slack_id LEFT JOIN fl ON fl.slack_id = u.slack_id
         ${filter} ORDER BY ${own(orders, sort, orders.joined)} LIMIT ${PAGE_SIZE} OFFSET ${page(offset)}`,
        params,
      ),
      db.query(`${base} SELECT count(*)::int AS n FROM u LEFT JOIN rsvps s ON s.slack_id = u.slack_id ${filter}`, params),
    ]);
    return {
      users: rows.rows.map((r) => ({
        slackId: r.slack_id,
        name: r.name ?? null,
        joinedAt: iso(r.at),
        projects: r.projects,
        referrals: r.referrals,
        balance: { approved: hours(r.approved), adjustments: hours(r.adjustments), spent: hours(r.spent), available: hours(r.available) },
        banned: r.banned === true,
        flags: r.flags,
      })),
      total: total.rows[0].n,
      pageSize: PAGE_SIZE,
    };
  }

  async userDetail(slackId) {
    const db = await this.db();
    const [signup, projects, orders, referred, referrer, code, activity, balance, adjustments, bans, flags] = await Promise.all([
      db.query("SELECT * FROM rsvps WHERE slack_id = $1", [slackId]),
      db.query(`${PROJECT_SELECT} WHERE p.slack_id = $1 ORDER BY p.created_at DESC`, [slackId]),
      db.query("SELECT o.*, s.name AS user_name FROM orders o LEFT JOIN rsvps s ON s.slack_id = o.slack_id WHERE o.slack_id = $1 ORDER BY o.created_at DESC", [slackId]),
      db.query(
        `SELECT r.referred_slack_id, r.at, s.name,
           (SELECT coalesce(sum(approved_hours), 0) FROM projects p WHERE p.slack_id = r.referred_slack_id AND p.status = 'approved') AS approved
         FROM referrals r LEFT JOIN rsvps s ON s.slack_id = r.referred_slack_id
         WHERE r.referrer_slack_id = $1 ORDER BY r.at DESC`,
        [slackId],
      ),
      db.query(
        `SELECT r.referrer_slack_id, r.at, s.name FROM referrals r LEFT JOIN rsvps s ON s.slack_id = r.referrer_slack_id
         WHERE r.referred_slack_id = $1`,
        [slackId],
      ),
      db.query("SELECT code FROM referral_codes WHERE slack_id = $1", [slackId]),
      db.query(
        `SELECT l.*, s.name AS user_name FROM admin_log l LEFT JOIN rsvps s ON s.slack_id = l.user_slack_id
         WHERE l.user_slack_id = $1 ORDER BY l.at DESC, l.id DESC LIMIT 50`,
        [slackId],
      ),
      balanceWith(db, slackId),
      db.query(
        `SELECT a.*, g.name AS by_name FROM shell_adjustments a LEFT JOIN rsvps g ON g.slack_id = a.created_by
         WHERE a.slack_id = $1 ORDER BY a.created_at DESC, a.id DESC LIMIT 100`,
        [slackId],
      ),
      db.query(
        `SELECT b.*, g.name AS by_name, l.name AS lifted_by_name FROM bans b LEFT JOIN rsvps g ON g.slack_id = b.banned_by LEFT JOIN rsvps l ON l.slack_id = b.lifted_by
         WHERE b.slack_id = $1 ORDER BY b.at DESC, b.id DESC LIMIT 20`,
        [slackId],
      ),
      db.query(
        `SELECT f.*, g.name AS by_name FROM user_flags f LEFT JOIN rsvps g ON g.slack_id = f.created_by
         WHERE f.slack_id = $1 ORDER BY f.created_at DESC, f.id DESC LIMIT 50`,
        [slackId],
      ),
    ]);
    const s = signup.rows[0];
    if (!s && !projects.rows.length && !orders.rows.length) throw new StoreError(404, "user not found");
    const by = referrer.rows[0];
    return {
      user: { slackId, name: s?.name ?? null, joinedAt: iso(s?.at), banned: bans.rows.some((b) => !b.lifted_at) || isBanned(slackId) },
      balance,
      adjustments: adjustments.rows.map((r) => ({
        id: String(r.id),
        amount: hours(r.amount),
        reason: r.reason,
        kind: r.kind,
        by: toUser(r.created_by, r.by_name),
        createdAt: iso(r.created_at),
      })),
      bans: bans.rows.map((r) => ({
        id: String(r.id),
        reason: r.reason,
        bannedBy: toUser(r.banned_by, r.by_name),
        at: iso(r.at),
        liftedAt: iso(r.lifted_at),
        liftedBy: r.lifted_by ? toUser(r.lifted_by, r.lifted_by_name) : null,
      })),
      flags: flags.rows.map((r) => ({ id: String(r.id), note: r.note, by: toUser(r.created_by, r.by_name), createdAt: iso(r.created_at), cleared: Boolean(r.cleared_at), clearedAt: iso(r.cleared_at) })),
      referralCode: code.rows[0]?.code ?? null,
      referredBy: by ? { ...toUser(by.referrer_slack_id, by.name), at: iso(by.at) } : null,
      referrals: referred.rows.map((r) => ({ ...toUser(r.referred_slack_id, r.name), at: iso(r.at), approvedHours: hours(r.approved), active: hours(r.approved) >= ACTIVE_REFERRAL_HOURS })),
      projects: projects.rows.map(toProject),
      orders: orders.rows.map(toOrder),
      activity: activity.rows.map(toLog),
    };
  }

  async adjustShells(actor, slackId, { amount, reason, kind = "manual" }) {
    const n = typeof amount === "string" && amount.trim() ? Number(amount) : amount;
    if (typeof n !== "number" || !Number.isFinite(n) || n === 0 || Math.abs(n) > MAX_ADJUSTMENT || Math.round(n * 100) / 100 !== n) {
      throw new StoreError(400, `the amount must be a non-zero number of shells up to ${MAX_ADJUSTMENT}, with at most 2 decimals`);
    }
    if (kind !== "manual" && kind !== "correction") throw new StoreError(400, "kind must be manual or correction");
    const why = text(reason, 500, "the reason", { required: true, min: 3 });
    if (slackId === actor.slackId) throw new StoreError(409, "you can't adjust your own balance, ask another admin");
    return this.transaction(async (client) => {
      if (n > 0 && !isOwner(actor)) {
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`grant:${actor.slackId}`]);
        const granted = await client.query("SELECT coalesce(sum(amount), 0) AS total FROM shell_adjustments WHERE created_by = $1 AND amount > 0 AND kind IN ('manual', 'correction') AND created_at > now() - interval '24 hours'", [actor.slackId]);
        const room = hours(NON_OWNER_DAILY_GRANT - Number(granted.rows[0].total));
        if (n > room) throw new StoreError(409, `admins who aren't owners can add at most ${formatShells(NON_OWNER_DAILY_GRANT)} in 24 hours, ${formatShells(Math.max(0, room))} left`);
      }
      const known = await client.query(
        "SELECT 1 FROM rsvps WHERE slack_id = $1 UNION ALL SELECT 1 FROM projects WHERE slack_id = $1 UNION ALL SELECT 1 FROM orders WHERE slack_id = $1 LIMIT 1",
        [slackId],
      );
      if (!known.rows[0]) throw new StoreError(404, "user not found");
      await lockBalance(client, slackId);
      const before = await balanceWith(client, slackId);
      if (hours(before.available + n) < 0) {
        throw new StoreError(409, `this would leave the balance at ${formatShells(hours(before.available + n))}. it has ${formatShells(before.available)} unspent`);
      }
      const row = await insertAdjustment(client, { slackId, amount: n, reason: why, kind, createdBy: actor.slackId });
      await writeLog(client, actor, "shells.adjust", `user:${slackId}`, slackId, { shells: n, reason: why, kind });
      return {
        adjustment: { id: String(row.id), amount: hours(row.amount), reason: row.reason, kind: row.kind, createdAt: iso(row.created_at) },
        balance: await balanceWith(client, slackId),
      };
    });
  }

  async banUser(actor, slackId, reason) {
    if (!isSlackId(slackId)) throw new StoreError(400, "that isn't a Slack user ID");
    if (slackId === actor.slackId) throw new StoreError(409, "you can't ban yourself");
    if (ownerIds().has(slackId)) throw new StoreError(409, "this person is an owner from ADMIN_SLACK_IDS and can't be banned here");
    const why = text(reason, BAN_REASON_MAX, "the reason", { required: true, min: 3 });
    const projects = await this.transaction(async (client) => {
      const inserted = await client.query(
        "INSERT INTO bans (slack_id, reason, banned_by) VALUES ($1, $2, $3) ON CONFLICT (slack_id) WHERE lifted_at IS NULL DO NOTHING RETURNING id",
        [slackId, why, actor.slackId],
      );
      if (!inserted.rows[0]) throw new StoreError(409, "this person is already banned");
      await client.query("SAVEPOINT drop_role");
      const removed = await client
        .query("DELETE FROM roles WHERE slack_id = $1 RETURNING role", [slackId])
        .then((r) => r.rows[0]?.role ?? null)
        .catch(async (err) => {
          await client.query("ROLLBACK TO SAVEPOINT drop_role");
          if (err?.code !== "42P01") throw err;
          return null;
        });
      if (removed === "admin" && !isOwner(actor)) throw new StoreError(409, "only owners can ban an admin");
      await writeLog(client, actor, "user.ban", `user:${slackId}`, slackId, { reason: why, ...(removed && { roleRemoved: removed }) });
      return (await client.query("SELECT id FROM projects WHERE slack_id = $1", [slackId])).rows;
    });
    setBannedLocally(slackId, true);
    for (const { id } of projects) forgetGalleryProject(id);
    return this.userDetail(slackId);
  }

  async unbanUser(actor, slackId) {
    if (!isSlackId(slackId)) throw new StoreError(400, "that isn't a Slack user ID");
    await this.transaction(async (client) => {
      const lifted = await client.query("UPDATE bans SET lifted_at = now(), lifted_by = $2 WHERE slack_id = $1 AND lifted_at IS NULL RETURNING reason", [slackId, actor.slackId]);
      if (!lifted.rows[0]) throw new StoreError(409, "this person isn't banned here");
      await writeLog(client, actor, "user.unban", `user:${slackId}`, slackId, { reason: lifted.rows[0].reason });
    });
    setBannedLocally(slackId, false);
    return this.userDetail(slackId);
  }

  async flagUser(actor, slackId, note) {
    if (!isSlackId(slackId)) throw new StoreError(400, "that isn't a Slack user ID");
    const clean = text(note, 500, "the note", { required: true, min: 3 });
    await this.transaction(async (client) => {
      const { rows } = await client.query("INSERT INTO user_flags (slack_id, note, created_by) VALUES ($1, $2, $3) RETURNING id", [slackId, clean, actor.slackId]);
      await writeLog(client, actor, "user.flag", `user:${slackId}`, slackId, { flag: String(rows[0].id), note: clean });
    });
    return this.userDetail(slackId);
  }

  async clearFlag(actor, slackId, flagId) {
    await this.transaction(async (client) => {
      const { rows } = await client.query("UPDATE user_flags SET cleared_at = now(), cleared_by = $3 WHERE id = $1 AND slack_id = $2 AND cleared_at IS NULL RETURNING note", [flagId, slackId, actor.slackId]);
      if (!rows[0]) throw new StoreError(404, "that flag doesn't exist or was already cleared");
      await writeLog(client, actor, "user.unflag", `user:${slackId}`, slackId, { flag: flagId, note: rows[0].note });
    });
    return this.userDetail(slackId);
  }

  async activity({ offset, target }) {
    const params = [];
    let filter = "";
    if (target) {
      params.push(target);
      filter = "WHERE l.target = $1";
    }
    const db = await this.db();
    const [rows, total] = await Promise.all([
      db.query(
        `SELECT l.*, s.name AS user_name FROM admin_log l LEFT JOIN rsvps s ON s.slack_id = l.user_slack_id
         ${filter} ORDER BY l.at DESC, l.id DESC LIMIT ${PAGE_SIZE} OFFSET ${page(offset)}`,
        params,
      ),
      db.query(`SELECT count(*)::int AS n FROM admin_log l ${filter}`, params),
    ]);
    return { entries: rows.rows.map(toLog), total: total.rows[0].n, pageSize: PAGE_SIZE };
  }
}

const g = globalThis;
export const adminStore = (g.__ttyAdminStorePg ??= new AdminStore());

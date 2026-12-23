import { z } from "zod";
import { QUEUE_TABS, adminStore } from "../../admin-store.mjs";
import { evidence, note } from "../../review-input.mjs";
import { idSchema, offsetSchema, querySchema, readTool, writeTool } from "../define.mjs";

export const REVIEW_WRITE_TOOLS = new Set(["claim_review", "claim_next_review", "decide_t1_review", "decide_t2_review", "decide_revert_approval"]);
const NOTE_KEYS = ["noteToMaker", "internalNote", "hackatimeRanges", "technicalNotes", "justification", "deflationReason", "duplicateJustification", "ageJustification", "additionalJustification"];
const longText = (describe) => z.string().max(4000).optional().describe(describe);

const decisionFields = {
  id: idSchema.describe("project id"),
  noteToMaker: longText("sent to the maker by DM and shown to them; required for changes and rejected"),
  internalNote: longText("only visible to reviewers; required for returned and reverted"),
  dismissedFlags: z.array(z.string().max(80)).max(50).optional().describe("flag codes from get_review you checked and dismiss, e.g. an apparent duplicate"),
};

const t2Fields = {
  trackedHours: z.number().min(0).max(1000).optional().describe("hours Hackatime tracked (approval only); refused when it is more than Hackatime shows for the project, or for an update more than it shows since the last approval. When Hackatime can't answer, only owners can approve more than the hours it showed when the project shipped, and only owners can approve when that number is unknown"),
  approvedHours: z.number().min(0).max(1000).optional().describe("hours approved, never more than trackedHours (approval only)"),
  challengeHours: z.number().min(0).max(1000).optional().describe("hours tracked inside the challenge window, for projects entered in a running challenge (approval only; no challenge bonus without it)"),
  hackatimeRanges: longText("Hackatime time ranges you verified (approval only)"),
  technicalNotes: longText("what was built and how, at least 40 characters, not a copy of the description (approval only)"),
  justification: longText("why the approved hours are right (approval only)"),
  deflationReason: longText("required when approvedHours is lower than trackedHours (approval only)"),
  duplicateJustification: longText("required when an open duplicate flag exists (approval only)"),
  ageJustification: longText("optional"),
  additionalJustification: longText("optional"),
  hackatimeUserId: z.string().max(40).optional(),
};

async function decide(actor, ctx, stage, args) {
  const body = { ...args, stage };
  for (const key of NOTE_KEYS) if (key in body) body[key] = note(body[key]);
  const result = await adminStore.decide(actor, args.id, body, { appUrl: ctx.appUrl });
  return { project: result.project, approvedShells: result.approvedShells, balance: result.balance, dm: result.dm, next: result.next };
}

export const reviewTools = [
  readTool({
    name: "list_review_queue",
    makerText: true,
    title: "List the review queue",
    description: "Lists projects waiting in a review stage (t1, fraud or t2) or finished (changes, approved, rejected, all), oldest first for the stages, with flags, claim holder and per-tab counts. Read only.",
    minRole: "reviewer",
    input: {
      tab: z.enum(QUEUE_TABS).default("t1"),
      q: querySchema.describe("matches project name, maker name, Slack ID, code URL or project id"),
      flagged: z.boolean().optional().describe("only projects with open flags"),
      unclaimed: z.boolean().optional().describe("only projects nobody else is reviewing"),
      dmFailed: z.boolean().optional().describe("only projects whose maker DM failed in the last 30 days"),
      offset: offsetSchema,
    },
    run: (actor, a) => adminStore.reviewQueue(actor.slackId, { tab: a.tab, q: a.q ?? "", flagged: a.flagged, unclaimed: a.unclaimed, dm: a.dmFailed ? "failed" : "", offset: a.offset ?? 0 }),
  }),
  readTool({
    name: "get_review",
    makerText: true,
    title: "Get a project for review",
    description: "The full review view of one project: details (including the pinned commit the maker shipped, its link, the claimed-hours fast pass and any challenge), review history, flags, related projects, maker balance, queue position and unified push status. No personal identity data: for reviewers who are not admins, a push blocked by the maker's identity checks shows only that, plus needsAgeJustification when the final review needs an age justification. Projects that were never shipped are admin only. Read only.",
    minRole: "reviewer",
    input: { id: idSchema.describe("project id") },
    target: (a) => `project:${a.id}`,
    run: (actor, a) => adminStore.reviewDetail(actor.slackId, a.id, { role: actor.role }),
  }),
  readTool({
    name: "get_review_evidence",
    makerText: true,
    title: "Get cached review evidence",
    description: "Hackatime hours, repository activity, README and demo checks for a project, plus the flags they raise, from the cache. Read only; use refresh_review_evidence to refetch.",
    minRole: "reviewer",
    input: { id: idSchema.describe("project id") },
    target: (a) => `project:${a.id}`,
    run: (actor, a) => evidence(a.id, false, actor.role),
  }),
  writeTool({
    name: "refresh_review_evidence",
    makerText: true,
    title: "Refresh review evidence",
    description: "Refetches Hackatime, repository and demo evidence for a project from the network and stores it. Changes only the evidence cache.",
    minRole: "reviewer",
    input: { id: idSchema.describe("project id") },
    target: (a) => `project:${a.id}`,
    run: (actor, a) => evidence(a.id, true, actor.role),
  }),
  writeTool({
    name: "claim_review",
    title: "Claim or release a project review",
    description: "Claims a submitted project for you for 30 minutes so others don't review it, takes it over from someone else (takeover, logged), or releases your claim (release). You can't claim your own project.",
    minRole: "reviewer",
    input: { id: idSchema.describe("project id"), takeover: z.boolean().optional(), release: z.boolean().optional() },
    target: (a) => `project:${a.id}`,
    run: (actor, a) => adminStore.claim(actor, a.id, { takeover: a.takeover === true, release: a.release === true }),
  }),
  writeTool({
    name: "claim_next_review",
    makerText: true,
    title: "Claim the next project in a stage",
    description: "Claims the oldest unclaimed project in the t1 or t2 queue for you and returns its id (null if the queue is empty).",
    minRole: "reviewer",
    input: { stage: z.enum(["t1", "t2"]) },
    run: (actor, a) => adminStore.claimNext(actor, a.stage),
  }),
  writeTool({
    name: "decide_t1_review",
    title: "Decide a project in T1",
    description:
      "Records your T1 decision on a project in the T1 queue and notifies the maker by DM: approved moves it to T2, changes sends it back for edits (noteToMaker required), rejected closes it (noteToMaker required). Approval needs every checklist item ticked, which you assert by listing all 16 item numbers you verified. The same validation as the admin panel applies, and the project must be claimed by you or unclaimed.",
    minRole: "reviewer",
    input: {
      ...decisionFields,
      decision: z.enum(["approved", "changes", "rejected"]),
      checklist: z.array(z.number().int().min(1).max(16)).max(16).optional().describe("numbers 1 to 16 of the checklist items you verified; approval needs all 16"),
    },
    target: (a) => `project:${a.id}`,
    run: (actor, a, ctx) => {
      const { checklist, ...rest } = a;
      return decide(actor, ctx, "t1", { ...rest, checklist: Object.fromEntries((checklist ?? []).map((n) => [n, true])) });
    },
  }),
  writeTool({
    name: "decide_t2_review",
    title: "Decide a project in T2",
    description:
      "Records your T2 decision on a project in the T2 queue and notifies the maker by DM. approved awards shells (the approved hours times the shell rate locked in when the maker shipped; needs trackedHours, approvedHours, hackatimeRanges, technicalNotes of at least 40 characters, justification, and deflationReason when approving fewer hours than tracked) and queues the unified push; returned sends it back to T1 (internalNote required); changes or rejected need noteToMaker. Same validation as the admin panel.",
    minRole: "reviewer",
    input: { ...decisionFields, ...t2Fields, decision: z.enum(["approved", "returned", "changes", "rejected"]) },
    target: (a) => `project:${a.id}`,
    run: (actor, a, ctx) => decide(actor, ctx, "t2", a),
  }),
  writeTool({
    name: "decide_revert_approval",
    title: "Revert an approved project",
    description: "Takes an approved project back to T2 and removes its awarded shells, cancelling its unified push. Fails if the maker has already spent the shells. internalNote is required.",
    minRole: "reviewer",
    input: { id: idSchema.describe("project id"), internalNote: z.string().min(1).max(2000).describe("why the approval is reverted"), noteToMaker: longText("optional message to the maker") },
    target: (a) => `project:${a.id}`,
    run: (actor, a, ctx) => decide(actor, ctx, "approved", { ...a, decision: "reverted" }),
  }),
];


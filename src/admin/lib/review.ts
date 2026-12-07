import type { Project, UnifiedPush, UserRef } from "@/admin/lib/api"

export type FlagLevel = "blocking" | "warning"

export type Flag = {
  code: string
  level: FlagLevel
  title: string
  meaning: string
  action: string
  duplicate?: boolean
  related?: RelatedProject[]
}

export type RelatedProject = { id: string; name: string; status: string; approvedHours: number; sameMaker: boolean }

export type Claim = UserRef & { at: string | null; active: boolean }

export type ReviewProject = Project

export type QueueRow = ReviewProject & {
  flags: Pick<Flag, "code" | "level" | "title">[]
  evidenceChecked: boolean
  updateOf: string | null
  dmFailed: boolean
}

export type QueueTab = "t1" | "t2" | "changes" | "approved" | "rejected" | "all"

export type Queue = { projects: QueueRow[]; counts: Record<QueueTab, number> }

export type Decision = "approved" | "changes" | "rejected" | "returned" | "reverted"
export type Stage = "t1" | "t2"

export type ReviewRecord = {
  id: string
  stage: Stage
  decision: Decision
  reviewer: UserRef
  trackedHours: number | null
  approvedHours: number | null
  checklist: Record<string, boolean>
  hackatimeRanges: string
  technicalNotes: string
  justification: string
  deflationReason: string
  duplicateJustification: string
  ageJustification: string
  additionalJustification: string
  noteToMaker: string
  internalNote: string
  dm: { status: "sent" | "failed" | "skipped"; detail: string } | null
  snapshot: { dismissedFlags?: string[]; flags?: string[]; commitCount?: number | null; evidenceFetchedAt?: string | null }
  createdAt: string
}

export type ReviewDetail = {
  project: ReviewProject
  history: ReviewRecord[]
  promotion: ReviewRecord | null
  flags: Flag[]
  related: { sameRepo: RelatedProject[]; sharedHackatime: RelatedProject[] }
  updateOf: RelatedProject | null
  maker: UserRef & {
    joinedAt: string | null
    balance: { approved: number; spent: number; available: number }
    projects: { id: string; name: string; status: string; approvedHours: number; reviewedAt: string | null }[]
  }
  unified: UnifiedPush | null
  queue: { stage: Stage | null; position: number | null; total: number; prev: string | null; next: string | null }
  config: { eventStart: string | null; claimMinutes: number; viewer: string; sameReviewerBothStages: boolean }
}

export type LinkCheck = {
  ok: boolean
  url: string
  finalUrl?: string
  status?: number
  contentType?: string | null
  ms: number
  error?: string
  redirects: string[]
}

export type Commit = { sha: string; date: string | null; message: string; author: string }

export type RepoChecks = {
  state: "ok" | "missing" | "unavailable" | "unsupported"
  host: "github" | "gitlab" | "codeberg" | null
  branch: string | null
  sha: string | null
  url: string | null
  license: { ok: boolean | null; name: string | null } | null
  readme: { ok: boolean | null; bytes: number | null } | null
}

export type RepoEvidence = {
  host: "github"
  status: "ok" | "unreachable" | "rate_limited" | "error"
  owner: string
  repo: string
  httpStatus?: number
  url?: string
  visibility?: string
  fork?: boolean
  archived?: boolean
  description?: string
  license?: string | null
  createdAt?: string | null
  pushedAt?: string | null
  defaultBranch?: string
  language?: string | null
  commitCount?: number
  commitsTruncated?: boolean
  commitsLimited?: boolean
  firstCommit?: string | null
  lastCommit?: string | null
  commits?: Commit[]
  commitDays?: Record<string, number>
  release?: { tag: string; name: string; url: string; publishedAt: string | null; assets: { name: string; size: number; downloads: number }[] } | null
  readme?: { status: "ok" | "missing" | "error" | "rate_limited"; text?: string; truncated?: boolean }
}

export type PackageEvidence = { registry: "npm" | "pypi" | "crates"; name: string; found: boolean | null; version?: string | null; updatedAt?: string | null; error?: string }

export type HackatimeEvidence = {
  status: "ok" | "none" | "not_connected" | "not_configured" | "unavailable"
  since: string | null
  totalSeconds: number
  challengeSeconds?: number | null
  hackatimeUserId: string | null
  projects: { name: string; seconds: number; tracked: boolean; first: string | null; last: string | null }[]
  error?: string
}

export type Evidence = {
  fetchedAt: string
  codeUrl: string
  demoUrl: string
  repo: RepoEvidence | null
  code: LinkCheck | null
  demo: LinkCheck | null
  package: PackageEvidence | null
  hackatime?: HackatimeEvidence
  checks?: RepoChecks | null
}

export type ChecklistItem = { id: number; group: "Hard requirements" | "Hours" | "Eligibility and duplicates"; label: string; detail: string }

export const CHECKLIST: ChecklistItem[] = [
  { id: 1, group: "Hard requirements", label: "Works as described", detail: "You ran it and the description's claims match what you saw." },
  { id: 2, group: "Hard requirements", label: "Public repo with real history", detail: "Full source in a public repo, with multiple commits that show progress. One commit for many hours isn't acceptable." },
  { id: 3, group: "Hard requirements", label: "README explains install and run", detail: "Someone with little technical knowledge can set it up in under 2 minutes." },
  { id: 4, group: "Hard requirements", label: "Playable URL works for anyone", detail: "For CLIs and TUIs: a package (npm, PyPI, crates.io, Homebrew) or a release build. Not source-only, Colab, video or a host slower than 30s." },
  { id: 5, group: "Hard requirements", label: "Screenshot is a still image", detail: "No GIF or video, and it shows the project. Check it on the Airtable submission." },
  { id: 6, group: "Hard requirements", label: "Description is present and accurate", detail: "It says what the project does, and it's true." },
  { id: 7, group: "Hard requirements", label: "Required fields are present", detail: "Name, email, birthday and full address on the Airtable submission." },
  { id: 8, group: "Hours", label: "Hackatime matches this repo", detail: "The Hackatime projects belong to this repo and the commits fall inside the window. Hours only count from the event start." },
  { id: 9, group: "Hours", label: "Hours fit the features", detail: "When in doubt, deflate. AI coding counts at 1/3 at most, art and assets at 30% of approved hours at most." },
  { id: 10, group: "Hours", label: "Justification is specific", detail: "Names technical features, not a list of languages, plus a deflation reason when approving less than claimed." },
  { id: 11, group: "Eligibility and duplicates", label: "Maker was 13 to 18", detail: "If they're 19 now, add an age justification." },
  { id: 12, group: "Eligibility and duplicates", label: "Not a duplicate", detail: "Not already in Unified or approved in tty, unless it's an update or team project with a duplicate justification." },
  { id: 13, group: "Eligibility and duplicates", label: "Not excluded work", detail: "No school assignment, paid Hack Club work, external hackathon time or block coding." },
  { id: 14, group: "Eligibility and duplicates", label: "No signs of fraud", detail: "No scripted heartbeats, plagiarism, fabricated history or one-prompt AI output. Fraud is rejected, never deflated to 0." },
  { id: 15, group: "Hard requirements", label: "Open-source licence", detail: "A LICENSE or COPYING file at the repo root, or a licence the host reports. The Submission card shows what was detected." },
  { id: 16, group: "Hard requirements", label: "README written by the maker", detail: "Not copied boilerplate or a template: it says what the app does and how to run it. The Submission card shows its length." },
]

export type DecisionForm = {
  trackedHours: string
  approvedHours: string
  challengeHours: string
  hackatimeRanges: string
  technicalNotes: string
  justification: string
  deflationReason: string
  duplicateJustification: string
  ageJustification: string
  additionalJustification: string
  noteToMaker: string
  internalNote: string
}

export function round(value: number) {
  return Math.round(value * 100) / 100
}

function usDate(value: string | Date) {
  const d = typeof value === "string" ? new Date(value.length === 10 ? `${value}T00:00:00Z` : value) : value
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}/${d.getUTCFullYear()}`
}

export function defaultRanges(project: ReviewProject, eventStart: string | null) {
  const end = project.submittedAt ?? project.updatedAt
  const range = eventStart ? `${usDate(eventStart)}-${usDate(end)}` : `M/D/YYYY-${usDate(end)}`
  return project.hackatimeProjects.map((name) => `${name} ${range}`).join(", ")
}

export function hackatimeDefaults(ev: HackatimeEvidence | undefined, eventStart: string | null, baselineHours = 0) {
  if (!ev || ev.status !== "ok") return null
  const ranges = ev.projects
    .map((p) => {
      if (!p.last) return ""
      const first = p.first && (!eventStart || p.first.slice(0, 10) >= eventStart) ? p.first : eventStart ?? p.first
      return `${p.name} ${first ? usDate(first) : "M/D/YYYY"}-${usDate(p.last)}`
    })
    .filter(Boolean)
    .join(", ")
  return { hours: String(Math.max(0, round(ev.totalSeconds / 3600 - baselineHours))), ranges }
}

export function duplicateTemplate(related: RelatedProject | null) {
  if (!related) return ""
  return `Update of tty project #${related.id} (${related.name}), approved before for ${related.approvedHours} hours. Only the work since that approval is counted here: `
}

export function justificationPreview(form: DecisionForm, projectId: string, origin: string) {
  const claimed = Number(form.trackedHours)
  const approved = Number(form.approvedHours)
  const deflated = Number.isFinite(claimed) && Number.isFinite(approved) && claimed - approved >= 0.05
  const today = new Date().toISOString().slice(0, 10)
  const additional = [
    `[HOURS] Hackatime tracked ${Number.isFinite(claimed) ? round(claimed) : "?"} hours; ${Number.isFinite(approved) ? round(approved) : "?"} hours approved.`,
    form.justification.trim(),
    form.additionalJustification.trim(),
    `Reviewed in the tty admin panel on ${today}: ${origin}/admin/review/${projectId}`,
  ]
    .filter(Boolean)
    .join(" ")
  const fields: [string, string][] = [
    ["Optional - Override Hours Spent", Number.isFinite(approved) ? String(round(approved)) : ""],
    ["Justification - Hackatime Project Name(s) + Date Range(s)", form.hackatimeRanges.trim()],
    ["Justification - Specific Technical Features", form.technicalNotes.trim()],
  ]
  if (deflated) fields.push(["Justification - Deflation Justification", `Deflated from ${round(claimed)} hours to ${round(approved)} hours. ${form.deflationReason.trim()}`])
  fields.push(["Justification - Additional Justification", additional])
  if (form.duplicateJustification.trim()) fields.push(["Optional - Override Duplicate Justification", form.duplicateJustification.trim()])
  if (form.ageJustification.trim()) fields.push(["Optional - Override Age Justification", form.ageJustification.trim()])
  return fields
}

export const DECISION_LABEL: Record<Decision, string> = {
  approved: "Approved",
  changes: "Changes requested",
  rejected: "Rejected",
  returned: "Sent back to T1",
  reverted: "Approval reverted",
}

export function decisionLabel(record: Pick<ReviewRecord, "stage" | "decision">) {
  if (record.decision === "approved") return record.stage === "t1" ? "T1 approved, sent to T2" : "T2 approved"
  return `${record.stage.toUpperCase()} ${DECISION_LABEL[record.decision].toLowerCase()}`
}

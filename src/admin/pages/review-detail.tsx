import * as React from "react"
import { cn } from "cn"
import { toast } from "sonner"
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  ExternalLinkIcon,
  KeyboardIcon,
  LockIcon,
  RefreshCwIcon,
  Undo2Icon,
} from "lucide-react"
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/admin/components/ui/alert"
import { Badge } from "@/admin/components/ui/badge"
import { Button } from "@/admin/components/ui/button"
import { Checkbox } from "@/admin/components/ui/checkbox"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/admin/components/ui/dialog"
import { Input } from "@/admin/components/ui/input"
import { Kbd } from "@/admin/components/ui/kbd"
import { Label } from "@/admin/components/ui/label"
import { Skeleton } from "@/admin/components/ui/skeleton"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/admin/components/ui/tabs"
import { Textarea } from "@/admin/components/ui/textarea"
import { ToggleGroup, ToggleGroupItem } from "@/admin/components/ui/toggle-group"
import { Failure, Mono, Panel, StatusBadge } from "@/admin/components/common"
import { Readme } from "@/admin/components/readme"
import { ApiError, get, post, useOwner, useResource, type UnifiedPush } from "@/admin/lib/api"
import { SlackAvatar } from "@/admin/components/slack-avatar"
import { ago, date, dateTime, displayName, hours, safeHref, shells } from "@/admin/lib/format"
import {
  CHECKLIST,
  decisionLabel,
  defaultRanges,
  hackatimeDefaults,
  duplicateTemplate,
  justificationPreview,
  round,
  type Claim,
  type Decision,
  type DecisionForm,
  type Evidence,
  type Flag,
  type LinkCheck,
  type RepoChecks,
  type ReviewProject,
  type RepoEvidence,
  type ReviewDetail,
  type ReviewRecord,
} from "@/admin/lib/review"
import { Link, navigate } from "@/admin/lib/router"
import { RetryPush } from "@/admin/pages/unified"

type Verdict = Exclude<Decision, "reverted">
type EvidenceState = { data: { evidence: Evidence; flags: Flag[] } | null; loading: boolean; error: string }

const EMPTY_FORM: DecisionForm = {
  trackedHours: "",
  approvedHours: "",
  challengeHours: "",
  hackatimeRanges: "",
  technicalNotes: "",
  justification: "",
  deflationReason: "",
  duplicateJustification: "",
  ageJustification: "",
  additionalJustification: "",
  noteToMaker: "",
  internalNote: "",
}

function typing(target: EventTarget | null) {
  return target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
}

function Card({ title, actions, children, className }: { title: React.ReactNode; actions?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <Panel className={className}>
      <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-2.5">
        <h2 className="text-sm font-medium">{title}</h2>
        {actions}
      </div>
      <div className="p-4">{children}</div>
    </Panel>
  )
}


function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1.5 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 truncate text-right">{children}</dd>
    </div>
  )
}

function CheckRow({ label, href: raw, check }: { label: string; href: string; check: LinkCheck | null | undefined }) {
  const href = safeHref(raw)
  return (
    <div className="flex flex-col gap-1.5 py-2.5 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <p className="text-xs text-muted-foreground">{label}</p>
        {href ? (
          <a href={href} target="_blank" rel="noopener noreferrer" className="block truncate text-sm underline-offset-4 hover:underline">
            {raw}
          </a>
        ) : raw ? (
          <p className="truncate text-sm text-bad">{raw} (not an http or https link)</p>
        ) : (
          <p className="text-sm text-bad">missing</p>
        )}
        {check?.finalUrl && check.finalUrl !== href ? <p className="truncate text-xs text-faint">ends at {check.finalUrl}</p> : null}
      </div>
      {href ? (
        <div className="flex flex-none items-center gap-2 text-xs">
          {check === undefined ? (
            <Skeleton className="h-5 w-28 bg-muted" />
          ) : check === null ? null : check.ok ? (
            <Badge variant="outline" className="max-w-64 justify-start border-ok/40 bg-ok/10 text-ok">
              <span className="truncate">{[check.status, check.contentType, `${check.ms}ms`].filter(Boolean).join(", ")}</span>
            </Badge>
          ) : (
            <Badge variant="outline" className="max-w-64 justify-start border-bad/40 bg-bad/10 text-bad" title={check.error}>
              <span className="truncate">
                {check.status ? `${check.status}, ` : ""}
                {check.error ?? "failed"}
              </span>
            </Badge>
          )}
          <Button variant="outline" size="sm" asChild>
            <a href={href} target="_blank" rel="noopener noreferrer">
              Open
              <ExternalLinkIcon data-icon="inline-end" />
            </a>
          </Button>
        </div>
      ) : null}
    </div>
  )
}

function CommitChart({ days, eventStart }: { days: Record<string, number>; eventStart: string | null }) {
  const keys = Object.keys(days).sort()
  if (!keys.length) return null
  const start = new Date(`${keys[0]}T00:00:00Z`).getTime()
  const end = new Date(`${keys.at(-1)}T00:00:00Z`).getTime()
  const span = Math.round((end - start) / 86400000) + 1
  const step = span > 120 ? 7 : 1
  const buckets: { label: string; count: number; beforeStart: boolean }[] = []
  for (let t = start; t <= end; t += step * 86400000) {
    let count = 0
    for (let d = 0; d < step; d++) count += days[new Date(t + d * 86400000).toISOString().slice(0, 10)] ?? 0
    const label = new Date(t).toISOString().slice(0, 10)
    buckets.push({ label, count, beforeStart: Boolean(eventStart && label < eventStart) })
  }
  const max = Math.max(...buckets.map((b) => b.count), 1)
  return (
    <figure>
      <div className="flex h-20 items-end gap-px" role="img" aria-label={`Commits per ${step === 7 ? "week" : "day"} from ${keys[0]} to ${keys.at(-1)}`}>
        {buckets.map((b) => (
          <span
            key={b.label}
            title={`${b.label}: ${b.count} commit${b.count === 1 ? "" : "s"}`}
            className={cn("min-w-px flex-1 rounded-t-[2px]", b.count ? (b.beforeStart ? "bg-warn/70" : "bg-ok/80") : "bg-muted")}
            style={{ height: b.count ? `${Math.max(8, (b.count / max) * 100)}%` : "3px" }}
          />
        ))}
      </div>
      <figcaption className="mt-1.5 flex justify-between text-[11px] text-faint">
        <span>{keys[0]}</span>
        <span>
          commits per {step === 7 ? "week" : "day"}
          {eventStart ? ", amber is before the event start" : ""}
        </span>
        <span>{keys.at(-1)}</span>
      </figcaption>
    </figure>
  )
}

function FactRow({ label, children, badge }: { label: string; children: React.ReactNode; badge: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5 py-2.5 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <p className="text-xs text-muted-foreground">{label}</p>
        <div className="text-sm">{children}</div>
      </div>
      <div className="flex flex-none items-center gap-2 text-xs">{badge}</div>
    </div>
  )
}

const PILL = { ok: "border-ok/40 bg-ok/10 text-ok", bad: "border-bad/40 bg-bad/10 text-bad", warn: "border-warn/40 bg-warn/10 text-warn" }

function RepoFacts({ project, checks, loading }: { project: ReviewProject; checks: RepoChecks | null | undefined; loading: boolean }) {
  const pinned = project.pinnedSha ?? null
  const pinnedHref = safeHref(project.pinnedUrl ?? "")
  const headMoved = Boolean(pinned && checks?.state === "ok" && checks.sha && !checks.sha.startsWith(pinned) && !pinned.startsWith(checks.sha))
  const headHref = safeHref(checks?.url ?? "")
  const pending = checks === undefined && loading
  const license = checks?.license
  const readme = checks?.readme
  return (
    <div className="mt-4 divide-y divide-border border-t border-border pt-4">
      <FactRow
        label="Reviewed commit"
        badge={
          pinned && headMoved ? (
            <Badge variant="outline" className={PILL.warn}>
              {headHref ? (
                <a href={headHref} target="_blank" rel="noopener noreferrer" className="underline-offset-2 hover:underline">
                  new commits since ship, head {checks?.sha?.slice(0, 7)}
                </a>
              ) : (
                "new commits since ship"
              )}
            </Badge>
          ) : pinned && checks?.state === "ok" ? (
            <Badge variant="outline" className={PILL.ok}>head unchanged</Badge>
          ) : pending ? (
            <Skeleton className="h-5 w-28 bg-muted" />
          ) : null
        }
      >
        {pinned ? (
          <>
            {pinnedHref ? (
              <a href={pinnedHref} target="_blank" rel="noopener noreferrer" className="underline-offset-4 hover:underline">
                <Mono>{pinned.slice(0, 12)}</Mono>
              </a>
            ) : (
              <Mono>{pinned.slice(0, 12)}</Mono>
            )}
            <span className="text-faint"> {project.pinnedBranch ?? ""}{project.pinnedAt ? `, pinned ${ago(project.pinnedAt)}` : ""}</span>
          </>
        ) : (
          <span className="text-warn">not pinned, the host API didn't answer when it shipped</span>
        )}
      </FactRow>
      <FactRow
        label="Open-source licence"
        badge={
          pending ? (
            <Skeleton className="h-5 w-24 bg-muted" />
          ) : license ? (
            <Badge variant="outline" className={license.ok === true ? PILL.ok : license.ok === false ? PILL.bad : PILL.warn}>
              {license.ok === true ? license.name ?? "found" : license.ok === false ? "none found" : "couldn't check"}
            </Badge>
          ) : null
        }
      >
        <span className="text-muted-foreground">A LICENSE or COPYING file at the root, or a licence the host reports.</span>
      </FactRow>
      <FactRow
        label="README written by the maker"
        badge={
          pending ? (
            <Skeleton className="h-5 w-24 bg-muted" />
          ) : readme ? (
            <Badge variant="outline" className={readme.ok === true ? PILL.ok : readme.ok === false ? PILL.bad : PILL.warn}>
              {readme.ok === null ? "couldn't check" : readme.bytes ? `${readme.bytes} bytes` : "none at the root"}
            </Badge>
          ) : null
        }
      >
        <span className="text-muted-foreground">Length is automatic. Read it in the README tab to confirm the maker wrote it.</span>
      </FactRow>
    </div>
  )
}

function RepoPanel({ repo, codeUrl, eventStart, state }: { repo: RepoEvidence | null | undefined; codeUrl: string; eventStart: string | null; state: EvidenceState }) {
  const [allAssets, setAllAssets] = React.useState(false)
  if (state.loading && !state.data) {
    return (
      <div className="grid gap-2">
        {Array.from({ length: 5 }, (_, i) => (
          <Skeleton key={i} className="h-4 w-full bg-muted" />
        ))}
      </div>
    )
  }
  if (state.error && !state.data) return <p className="text-sm text-bad">{state.error}</p>
  if (!repo) {
    return (
      <p className="text-sm text-muted-foreground">
        {codeUrl ? "This repo isn't on GitHub, so only the link check above runs. Check the history and README by hand." : "No code URL."}
      </p>
    )
  }
  if (repo.status !== "ok") {
    return (
      <p className="text-sm text-muted-foreground">
        {repo.status === "unreachable"
          ? `GitHub answered ${repo.httpStatus} for ${repo.owner}/${repo.repo}. It's private, renamed or deleted.`
          : repo.status === "rate_limited"
            ? "The GitHub API rate limit is used up. Refresh in a few minutes, or set GITHUB_TOKEN on the server."
            : "GitHub returned an error. Try refreshing."}
      </p>
    )
  }
  return (
    <div className="grid gap-5">
      <dl className="grid gap-x-8 sm:grid-cols-2">
        <Field label="Visibility">
          {repo.visibility}
          {repo.fork ? ", fork" : ""}
          {repo.archived ? ", archived" : ""}
        </Field>
        <Field label="License">{repo.license ?? <span className="text-faint">none</span>}</Field>
        <Field label="Created">{date(repo.createdAt ?? null)}</Field>
        <Field label="Last push">{date(repo.pushedAt ?? null)}</Field>
        <Field label="Default branch">
          <Mono>{repo.defaultBranch}</Mono>
        </Field>
        <Field label="Commits">
          {repo.commitCount}
          {repo.commitsTruncated ? "+" : ""}
          {repo.commitsLimited ? " (rate limited)" : ""}
        </Field>
        <Field label={repo.commitsTruncated ? "Oldest fetched" : "First commit"}>{dateTime(repo.firstCommit ?? null)}</Field>
        <Field label="Last commit">{dateTime(repo.lastCommit ?? null)}</Field>
      </dl>
      <div>
        <p className="mb-1.5 text-xs text-muted-foreground">Latest release</p>
        {repo.release ? (
          <div className="text-sm">
            {safeHref(repo.release.url) ? (
              <a href={safeHref(repo.release.url)} target="_blank" rel="noopener noreferrer" className="font-medium underline-offset-4 hover:underline">
                {repo.release.name || repo.release.tag}
              </a>
            ) : (
              <span className="font-medium">{repo.release.name || repo.release.tag}</span>
            )}
            <span className="text-faint"> {date(repo.release.publishedAt)}</span>
            {repo.release.assets.length ? (
              <ul className="mt-1.5 flex flex-wrap gap-1.5">
                {(allAssets ? repo.release.assets : repo.release.assets.slice(0, 6)).map((a) => (
                  <li key={a.name}>
                    <Badge variant="outline" className="font-mono text-[11px]">
                      {a.name}
                    </Badge>
                  </li>
                ))}
                {repo.release.assets.length > 6 ? (
                  <li>
                    <button type="button" onClick={() => setAllAssets((v) => !v)} className="h-5 rounded-4xl px-2 text-[11px] text-muted-foreground hover:text-foreground">
                      {allAssets ? "show fewer" : `+${repo.release.assets.length - 6} more`}
                    </button>
                  </li>
                ) : null}
              </ul>
            ) : (
              <p className="text-xs text-warn">no downloadable assets</p>
            )}
          </div>
        ) : (
          <p className="text-sm text-faint">none</p>
        )}
      </div>
      {repo.commitDays ? <CommitChart days={repo.commitDays} eventStart={eventStart} /> : null}
      {repo.commits?.length ? (
        <div className="-mx-4 max-h-80 overflow-y-auto border-t border-border">
          <table className="w-full text-[13px]">
            <tbody>
              {repo.commits.map((c) => (
                <tr key={c.sha + c.date} className="border-b border-border/60 last:border-0">
                  <td className="py-1.5 pr-3 pl-4 whitespace-nowrap text-faint tabular-nums">{c.date ? date(c.date) : "-"}</td>
                  <td className="py-1.5 pr-3">
                    <Mono className="text-[12px]">{c.sha}</Mono>
                  </td>
                  <td className="w-full max-w-0 truncate py-1.5 pr-3" title={c.message}>
                    {c.message}
                  </td>
                  <td className="hidden py-1.5 pr-4 whitespace-nowrap text-muted-foreground sm:table-cell">{c.author}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  )
}

function ReadmePanel({ repo }: { repo: RepoEvidence | null | undefined }) {
  const [raw, setRaw] = React.useState(false)
  const readme = repo?.status === "ok" ? repo.readme : null
  if (!readme) return <p className="text-sm text-muted-foreground">No README to show. It's only fetched for public GitHub repos.</p>
  if (readme.status === "missing") return <p className="text-sm text-bad">The repo has no README.</p>
  if (readme.status !== "ok" || !readme.text) return <p className="text-sm text-muted-foreground">The README couldn't be loaded.</p>
  const base = `https://github.com/${repo!.owner}/${repo!.repo}/blob/${repo!.defaultBranch ?? "main"}/`
  return (
    <div>
      <div className="mb-3 flex items-center justify-between">
        <p className="text-xs text-muted-foreground">
          Raw HTML is stripped and images are shown as links.{readme.truncated ? " Truncated at 200 KB." : ""}
        </p>
        <Button variant="outline" size="xs" onClick={() => setRaw((r) => !r)}>
          {raw ? "Rendered" : "Raw markdown"}
        </Button>
      </div>
      {raw ? <pre className="max-h-[32rem] overflow-auto rounded-lg border border-border bg-field p-3 font-mono text-[12.5px] whitespace-pre-wrap">{readme.text}</pre> : <Readme text={readme.text} base={base} />}
    </div>
  )
}

function FlagsBar({ flags, dismissed, onToggle, loadingEvidence }: { flags: Flag[]; dismissed: Set<string>; onToggle: (code: string) => void; loadingEvidence: boolean }) {
  const open = flags.filter((f) => !dismissed.has(f.code))
  const closed = flags.filter((f) => dismissed.has(f.code))
  if (!flags.length) {
    return (
      <div className="rounded-xl border border-border px-4 py-3 text-sm text-muted-foreground">
        {loadingEvidence ? "Checking the repo and links for flags..." : "No flags. Still check everything on the list."}
      </div>
    )
  }
  return (
    <div className="grid gap-2">
      {open.map((flag) => (
        <Alert key={flag.code} className={cn("pr-24", flag.level === "blocking" ? "border-bad/40 bg-bad/5" : "border-warn/40 bg-warn/5")}>
          {flag.level === "blocking" ? <CircleAlertIcon className="text-bad" /> : <AlertTriangleIcon className="text-warn" />}
          <AlertTitle className={flag.level === "blocking" ? "text-bad" : "text-warn"}>{flag.title}</AlertTitle>
          <AlertDescription>
            <p>
              {flag.meaning} <span className="text-foreground/90">{flag.action}</span>
            </p>
            {flag.related?.length ? (
              <p className="mt-1 flex flex-wrap gap-x-3">
                {flag.related.map((r) => (
                  <Link key={r.id} to={`/review/${r.id}`} className="underline underline-offset-4">
                    #{r.id} {r.name} ({r.status}
                    {r.status === "approved" ? `, ${hours(r.approvedHours)}` : ""})
                  </Link>
                ))}
              </p>
            ) : null}
          </AlertDescription>
          {flag.code !== "SELF_REVIEW" ? (
            <AlertAction>
              <Button variant="ghost" size="xs" onClick={() => onToggle(flag.code)}>
                Dismiss
              </Button>
            </AlertAction>
          ) : null}
        </Alert>
      ))}
      {closed.length ? (
        <p className="flex flex-wrap items-center gap-1.5 text-xs text-faint">
          Dismissed:
          {closed.map((f) => (
            <button key={f.code} type="button" onClick={() => onToggle(f.code)} className="rounded-full border border-border px-2 py-0.5 hover:text-foreground" title="Restore this flag">
              {f.title}
            </button>
          ))}
        </p>
      ) : null}
    </div>
  )
}

const PUSH_LABEL: Record<string, string> = { pending: "queued", sending: "sending", sent: "sent", dry_run: "dry run", failed: "failed", cancelled: "cancelled" }

function UnifiedCard({ push, admin, onChange }: { push: UnifiedPush | null; admin: boolean; onChange: (push: UnifiedPush) => void }) {
  if (!push) return null
  return (
    <Card
      title="Unified push"
      actions={
        <Badge
          variant="outline"
          className={cn(push.status === "failed" ? "border-bad/40 bg-bad/10 text-bad" : push.status === "sent" ? "border-ok/40 bg-ok/10 text-ok" : "border-warn/40 bg-warn/10 text-warn")}
        >
          {PUSH_LABEL[push.status] ?? push.status}
        </Badge>
      }
    >
      <p className="text-sm text-muted-foreground">
        {push.attempts} attempt{push.attempts === 1 ? "" : "s"}, updated {ago(push.updatedAt)}
        {push.sentAt ? `, sent ${ago(push.sentAt)}` : ""}
      </p>
      {push.lastError ? <p className={cn("mt-2 text-sm text-pretty", push.status === "failed" ? "text-bad" : "text-muted-foreground")}>{push.lastError}</p> : null}
      {admin && push.status !== "sent" && push.status !== "sending" ? (
        <div className="mt-3">
          <RetryPush push={push} onDone={onChange} size="sm" />
        </div>
      ) : null}
    </Card>
  )
}

function ScreenshotCard({ project }: { project: ReviewDetail["project"] }) {
  const [failed, setFailed] = React.useState(false)
  React.useEffect(() => setFailed(false), [project.id, project.screenshotUrl])
  return (
    <Card title="Screenshot">
      {!project.screenshotUrl ? (
        <p className="text-sm text-bad">No screenshot added.</p>
      ) : failed ? (
        <p className="text-sm text-bad text-pretty">The screenshot couldn't be loaded as an image: {project.screenshotUrl}</p>
      ) : (
        <img
          src={`/api/admin/review/screenshot?id=${encodeURIComponent(project.id)}`}
          alt={`Screenshot of ${project.name}`}
          className="max-h-64 w-full rounded-lg border border-border bg-muted object-contain"
          onError={() => setFailed(true)}
        />
      )}
    </Card>
  )
}

function History({ history }: { history: ReviewRecord[] }) {
  if (!history.length) return <p className="text-sm text-muted-foreground">No earlier reviews.</p>
  return (
    <ol className="grid gap-4">
      {history.map((r) => (
        <li key={r.id} className="border-l-2 border-border pl-3">
          <p className="text-sm">
            <span
              className={cn(
                "font-medium",
                r.decision === "approved" ? "text-ok" : r.decision === "rejected" ? "text-bad" : r.decision === "changes" ? "text-warn" : "text-warn",
              )}
            >
              {decisionLabel(r)}
            </span>
            {r.decision === "approved" && r.stage === "t2" && r.approvedHours !== null ? (
              <span>
                {" "}
                {hours(r.approvedHours)}
                {r.trackedHours !== null && r.trackedHours !== r.approvedHours ? <span className="text-muted-foreground"> of {hours(r.trackedHours)}</span> : null}
              </span>
            ) : null}
            <span className="text-muted-foreground">
              {" "}
              by {displayName(r.reviewer)}, {dateTime(r.createdAt)}
            </span>
          </p>
          {r.dm ? (
            <p className={cn("mt-1 text-xs", r.dm.status === "failed" ? "text-bad" : "text-faint")}>
              Slack DM to maker: {r.dm.status}
              {r.dm.detail ? `, ${r.dm.detail}` : ""}
            </p>
          ) : null}
          {r.noteToMaker ? (
            <p className="mt-1 text-[13px] whitespace-pre-line text-pretty">
              <span className="text-faint">To maker: </span>
              {r.noteToMaker}
            </p>
          ) : null}
          {r.internalNote ? (
            <p className="mt-1 text-[13px] whitespace-pre-line text-muted-foreground text-pretty">
              <span className="text-faint">Internal: </span>
              {r.internalNote}
            </p>
          ) : null}
          {r.technicalNotes ? (
            <details className="mt-1 text-[13px] text-muted-foreground">
              <summary className="cursor-pointer text-faint hover:text-muted-foreground">Justification</summary>
              <dl className="mt-1 grid gap-1">
                {(
                  [
                    ["Hackatime", r.hackatimeRanges],
                    ["Features", r.technicalNotes],
                    ["Hours", r.justification],
                    ["Deflation", r.deflationReason],
                    ["Duplicate", r.duplicateJustification],
                    ["Age", r.ageJustification],
                    ["Additional", r.additionalJustification],
                  ] as const
                )
                  .filter(([, v]) => v)
                  .map(([k, v]) => (
                    <div key={k}>
                      <dt className="inline text-faint">{k}: </dt>
                      <dd className="inline whitespace-pre-line">{v}</dd>
                    </div>
                  ))}
              </dl>
            </details>
          ) : null}
          {r.stage === "t1" && r.decision === "approved" ? <p className="mt-1 text-xs text-faint">Checklist {Object.values(r.checklist).filter(Boolean).length}/{CHECKLIST.length}</p> : null}
          {r.snapshot.dismissedFlags?.length ? <p className="mt-1 text-xs text-faint">Dismissed flags: {r.snapshot.dismissedFlags.join(", ")}</p> : null}
        </li>
      ))}
    </ol>
  )
}

const SHORTCUTS: [string, string][] = [
  ["1-9, 0", "toggle checklist items 1-10 (T1)"],
  ["a / c / x", "approve, request changes, reject"],
  ["b", "send back to T1 (T2 only)"],
  ["h / t", "focus hours, technical features (T2)"],
  ["m / i", "focus note to maker, internal note"],
  ["g / d", "open the repo, open the demo"],
  ["[ / ]", "previous or next submission"],
  ["Ctrl+Enter", "submit the decision"],
  ["Esc", "leave a field, then back to the queue"],
  ["?", "this sheet"],
]

function TextField({
  id,
  label,
  hint,
  value,
  onChange,
  required,
  rows = 3,
  max = 2000,
  inputRef,
  placeholder,
}: {
  id: string
  label: string
  hint?: string
  value: string
  onChange: (value: string) => void
  required?: boolean
  rows?: number
  max?: number
  inputRef?: React.Ref<HTMLTextAreaElement>
  placeholder?: string
}) {
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id} className="flex-wrap">
        {label}
        {required ? null : <span className="font-normal text-faint">optional</span>}
      </Label>
      <Textarea id={id} ref={inputRef} value={value} onChange={(e) => onChange(e.target.value)} rows={rows} maxLength={max} required={required} placeholder={placeholder} />
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  )
}

export function ReviewDetailPage({ id }: { id: string }) {
  const { data, error, reload } = useResource<ReviewDetail>(`/api/admin/review?id=${encodeURIComponent(id)}`)
  const [evidence, setEvidence] = React.useState<EvidenceState>({ data: null, loading: true, error: "" })
  const [claim, setClaim] = React.useState<Claim | null>(null)
  const [claimError, setClaimError] = React.useState("")
  const [dismissed, setDismissed] = React.useState<Set<string>>(new Set())
  const [checks, setChecks] = React.useState<Record<number, boolean>>({})
  const [verdict, setVerdict] = React.useState<Verdict | "">("")
  const [form, setForm] = React.useState<DecisionForm>(EMPTY_FORM)
  const [approvedTouched, setApprovedTouched] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  const [formError, setFormError] = React.useState("")
  const [confirmReject, setConfirmReject] = React.useState(false)
  const [revertOpen, setRevertOpen] = React.useState(false)
  const [shortcuts, setShortcuts] = React.useState(false)
  const [guidance, setGuidance] = React.useState(false)
  const hoursRef = React.useRef<HTMLInputElement>(null)
  const featuresRef = React.useRef<HTMLTextAreaElement>(null)
  const noteRef = React.useRef<HTMLTextAreaElement>(null)
  const internalRef = React.useRef<HTMLTextAreaElement>(null)
  const panelRef = React.useRef<HTMLDivElement>(null)

  const project = data?.project
  const viewer = data?.config.viewer ?? ""
  const owner = useOwner() === true
  const own = Boolean(project && project.user.slackId === viewer) && !owner
  const heldByOther = Boolean(claim?.active && claim.slackId !== viewer)
  const reviewable = project?.status === "submitted" && !own && !heldByOther

  const loadEvidence = React.useCallback(
    async (refresh: boolean) => {
      setEvidence((s) => ({ ...s, loading: true, error: "" }))
      try {
        const path = `/api/admin/review/evidence?id=${encodeURIComponent(id)}`
        const result = refresh ? await post<EvidenceState["data"]>(path, {}) : await get<EvidenceState["data"]>(path)
        setEvidence({ data: result, loading: false, error: "" })
      } catch (err) {
        setEvidence((s) => ({ ...s, loading: false, error: err instanceof Error ? err.message : String(err) }))
      }
    },
    [id],
  )

  React.useEffect(() => {
    setEvidence({ data: null, loading: true, error: "" })
    setDismissed(new Set())
    setChecks({})
    setVerdict("")
    setForm(EMPTY_FORM)
    setApprovedTouched(false)
    setFormError("")
    setClaim(null)
    setClaimError("")
    void loadEvidence(false)
  }, [id, loadEvidence])

  React.useEffect(() => {
    if (!data || data.project.id !== id) return
    setClaim(data.project.claim)
    setForm((f) => ({
      ...f,
      trackedHours: f.trackedHours || (data.project.trackedHours !== null ? String(data.project.trackedHours) : ""),
      approvedHours: f.approvedHours || (data.project.trackedHours !== null ? String(data.project.trackedHours) : ""),
      hackatimeRanges: f.hackatimeRanges || defaultRanges(data.project, data.config.eventStart),
      duplicateJustification: f.duplicateJustification || duplicateTemplate(data.updateOf),
    }))
    if (data.project.status === "submitted" && data.project.user.slackId !== data.config.viewer) {
      post<{ claim: Claim | null }>(`/api/admin/review/claim?id=${encodeURIComponent(id)}`, {})
        .then((r) => setClaim(r.claim))
        .catch((err) => setClaimError(err instanceof ApiError ? err.message : String(err)))
    }
  }, [data, id])

  const me = useResource<{ role: string }>("/api/admin/me")
  const [unifiedPush, setUnifiedPush] = React.useState<UnifiedPush | null>(null)
  React.useEffect(() => setUnifiedPush(data?.unified ?? null), [data])
  const autofilled = React.useRef({ tracked: "", ranges: "" })
  const liveHackatime = evidence.data?.evidence.hackatime
  React.useEffect(() => {
    if (!data || data.project.id !== id) return
    const found = hackatimeDefaults(liveHackatime, data.config.eventStart, data.project.isUpdate ? data.project.trackedBaseline : 0)
    if (!found) return
    const last = autofilled.current
    setForm((f) => ({
      ...f,
      trackedHours: !f.trackedHours || f.trackedHours === last.tracked || (!approvedTouched && f.trackedHours === String(data.project.trackedHours)) ? found.hours : f.trackedHours,
      approvedHours: !approvedTouched ? found.hours : f.approvedHours,
      hackatimeRanges: found.ranges && (!f.hackatimeRanges || f.hackatimeRanges === last.ranges || f.hackatimeRanges === defaultRanges(data.project, data.config.eventStart)) ? found.ranges : f.hackatimeRanges,
    }))
    autofilled.current = { tracked: found.hours, ranges: found.ranges }
  }, [liveHackatime, data, id, approvedTouched])

  const challengeAutofilled = React.useRef("")
  const windowSeconds = liveHackatime?.challengeSeconds
  React.useEffect(() => {
    if (typeof windowSeconds !== "number") return
    const found = String(round(windowSeconds / 3600))
    setForm((f) => (!f.challengeHours || f.challengeHours === challengeAutofilled.current ? { ...f, challengeHours: found } : f))
    challengeAutofilled.current = found
  }, [windowSeconds])

  const takeOver = async () => {
    try {
      const r = await post<{ claim: Claim }>(`/api/admin/review/claim?id=${encodeURIComponent(id)}`, { takeover: true })
      setClaim(r.claim)
      setClaimError("")
      toast.success("You're reviewing this now")
    } catch (err) {
      toast.error("Couldn't take over", { description: err instanceof Error ? err.message : String(err) })
    }
  }

  const flags = React.useMemo(
    () => [...(data?.flags ?? []), ...(evidence.data?.flags ?? [])].sort((a, b) => (a.level === b.level ? 0 : a.level === "blocking" ? -1 : 1)),
    [data, evidence.data],
  )
  const openBlocking = flags.filter((f) => f.level === "blocking" && !dismissed.has(f.code))
  const openDuplicate = flags.some((f) => f.duplicate && !dismissed.has(f.code))
  const claimed = Number(form.trackedHours)
  const approved = Number(form.approvedHours)
  const hoursValid = form.trackedHours.trim() !== "" && form.approvedHours.trim() !== "" && Number.isFinite(claimed) && Number.isFinite(approved) && claimed >= 0 && claimed <= 1000 && approved >= 0 && approved <= claimed
  const deflated = hoursValid && claimed - approved >= 0.05
  const allChecked = CHECKLIST.every((item) => checks[item.id])
  const features = form.technicalNotes.trim()
  const featuresValid = features.length >= 40 && features.toLowerCase() !== (project?.description ?? "").trim().toLowerCase()

  const stage = data?.queue.stage ?? null
  const problems: string[] = []
  if (verdict === "approved" && stage === "t1") {
    if (!allChecked) problems.push(`tick all ${CHECKLIST.length} checklist items`)
    if (openBlocking.length) problems.push(`resolve or dismiss ${openBlocking.length} blocking flag${openBlocking.length === 1 ? "" : "s"}`)
  } else if (verdict === "approved" && stage === "t2") {
    if (!hoursValid) problems.push("enter tracked hours and approved hours no higher than tracked")
    if (project?.challenge?.multiplier && (form.challengeHours.trim() === "" || !(Number(form.challengeHours) >= 0))) problems.push("enter the hours tracked during the challenge")
    if (!form.hackatimeRanges.trim()) problems.push("add the Hackatime ranges")
    if (!featuresValid) problems.push("describe the technical features (40+ characters, not the description)")
    if (!form.justification.trim()) problems.push("explain the hours")
    if (deflated && !form.deflationReason.trim()) problems.push("give a deflation reason")
    if (openDuplicate && !form.duplicateJustification.trim()) problems.push("write a duplicate justification")
  } else if (verdict === "changes" || verdict === "rejected") {
    if (!form.noteToMaker.trim()) problems.push("write a note to the maker")
  } else if (verdict === "returned") {
    if (!form.internalNote.trim()) problems.push("say why it goes back to T1 in the internal note")
  }
  const canSubmit = reviewable && verdict !== "" && !problems.length && !busy

  const set = (key: keyof DecisionForm) => (value: string) => {
    setForm((f) => {
      const next = { ...f, [key]: value }
      if (key === "trackedHours" && !approvedTouched) next.approvedHours = value
      return next
    })
    if (key === "approvedHours") setApprovedTouched(true)
  }

  const submit = React.useCallback(
    async (decision: Decision) => {
      if (!project) return
      setBusy(true)
      setFormError("")
      try {
        const final = stage === "t2" && decision === "approved"
        const body =
          decision === "reverted"
            ? { decision, stage: "approved", internalNote: form.internalNote }
            : {
                decision,
                stage,
                checklist: stage === "t1" ? checks : undefined,
                dismissedFlags: [...dismissed],
                ...form,
                trackedHours: final ? round(claimed) : undefined,
                approvedHours: final ? round(approved) : undefined,
              }
        const result = await post<{ project: { name: string; approvedHours: number }; approvedShells?: number; balance: { available: number }; next: string | null }>(
          `/api/admin/review/decision?id=${encodeURIComponent(project.id)}`,
          body,
        )
        const label =
          decision === "approved"
            ? final
              ? `Approved ${result.project.name} for ${hours(result.project.approvedHours)}, ${shells(result.approvedShells ?? 0)} granted`
              : `Sent ${result.project.name} to T2`
            : decision === "returned"
              ? `Sent ${result.project.name} back to T1`
              : decision === "changes"
              ? `Requested changes on ${result.project.name}`
              : decision === "rejected"
                ? `Rejected ${result.project.name}`
                : `Reverted ${result.project.name} to review`
        toast.success(label, { description: `${displayName(project.user)} has ${hours(result.balance.available)} available` })
        setConfirmReject(false)
        setRevertOpen(false)
        if (decision === "reverted") reload()
        else navigate(result.next ? `/review/${result.next}` : `/review?tab=${stage ?? "t1"}`)
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        setFormError(message)
        if (decision === "reverted") toast.error("Couldn't revert", { description: message })
      } finally {
        setBusy(false)
      }
    },
    [project, stage, form, checks, dismissed, claimed, approved, reload],
  )

  const trySubmit = React.useCallback(() => {
    if (!canSubmit || !verdict) return
    if (verdict === "rejected") setConfirmReject(true)
    else void submit(verdict)
  }, [canSubmit, verdict, submit])

  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!data) return
      const inField = typing(event.target)
      if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
        event.preventDefault()
        trySubmit()
        return
      }
      if (event.key === "Escape") {
        if (document.querySelector("[role=dialog], [role=alertdialog]")) return
        if (inField) (event.target as HTMLElement).blur()
        else navigate(`/review?tab=${data.queue.stage ?? "all"}`)
        return
      }
      if (inField || event.metaKey || event.ctrlKey || event.altKey || document.querySelector("[role=dialog], [role=alertdialog]")) return
      const key = event.key
      if (/^[0-9]$/.test(key) && reviewable && stage === "t1") {
        event.preventDefault()
        const n = key === "0" ? 10 : Number(key)
        setChecks((c) => ({ ...c, [n]: !c[n] }))
      } else if ((key === "a" || key === "c" || key === "x" || (key === "b" && stage === "t2")) && reviewable) {
        event.preventDefault()
        setVerdict(key === "a" ? "approved" : key === "c" ? "changes" : key === "b" ? "returned" : "rejected")
      } else if (key === "i" && reviewable) {
        event.preventDefault()
        if (!verdict) setVerdict("changes")
        window.setTimeout(() => internalRef.current?.focus(), 0)
      } else if (key === "h" && reviewable && stage === "t2") {
        event.preventDefault()
        setVerdict("approved")
        window.setTimeout(() => hoursRef.current?.focus(), 0)
      } else if (key === "t" && reviewable && stage === "t2") {
        event.preventDefault()
        setVerdict("approved")
        window.setTimeout(() => featuresRef.current?.focus(), 0)
      } else if (key === "m" && reviewable) {
        event.preventDefault()
        if (!verdict) setVerdict("changes")
        window.setTimeout(() => noteRef.current?.focus(), 0)
      } else if (key === "g" && safeHref(data.project.codeUrl)) {
        window.open(safeHref(data.project.codeUrl), "_blank", "noopener,noreferrer")
      } else if (key === "d" && safeHref(data.project.demoUrl)) {
        window.open(safeHref(data.project.demoUrl), "_blank", "noopener,noreferrer")
      } else if (key === "[" && data.queue.prev) {
        navigate(`/review/${data.queue.prev}`)
      } else if (key === "]" && data.queue.next) {
        navigate(`/review/${data.queue.next}`)
      } else if (key === "?") {
        setShortcuts(true)
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [data, stage, reviewable, verdict, trySubmit])

  if (error && !data) {
    return (
      <Panel>
        <Failure error={error} onRetry={reload} />
      </Panel>
    )
  }
  if (!data || !project || data.project.id !== id) {
    return (
      <div className="grid gap-4">
        <Skeleton className="h-10 w-72 bg-card" />
        <div className="grid gap-4 lg:grid-cols-3">
          <Skeleton className="h-96 rounded-xl bg-card lg:col-span-2" />
          <Skeleton className="h-96 rounded-xl bg-card" />
        </div>
      </div>
    )
  }

  const ev = evidence.data?.evidence
  const repo = ev ? ev.repo : undefined
  const preview = justificationPreview(form, project.id, window.location.origin)
  const otherApproved = data.maker.projects.filter((p) => p.status === "approved")

  return (
    <>
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <Button variant="ghost" size="sm" asChild className="-ml-2">
          <Link to={`/review?tab=${project.reviewStage ?? (["changes", "approved", "rejected"].includes(project.status) ? project.status : "all")}`}>
            <ArrowLeftIcon data-icon="inline-start" />
            Queue
          </Link>
        </Button>
        <div className="flex items-center gap-1.5 text-sm text-muted-foreground">
          {data.queue.position ? (
            <span className="mr-1 tabular-nums">
              {data.queue.position} of {data.queue.total}
            </span>
          ) : null}
          <Button variant="outline" size="icon-sm" disabled={!data.queue.prev} onClick={() => data.queue.prev && navigate(`/review/${data.queue.prev}`)} aria-label="Previous submission">
            <ChevronLeftIcon />
          </Button>
          <Button variant="outline" size="icon-sm" disabled={!data.queue.next} onClick={() => data.queue.next && navigate(`/review/${data.queue.next}`)} aria-label="Next submission">
            <ChevronRightIcon />
          </Button>
          <Button variant="ghost" size="icon-sm" onClick={() => setShortcuts(true)} aria-label="Keyboard shortcuts">
            <KeyboardIcon />
          </Button>
        </div>
      </div>

      <header className="mb-6">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <h1 className="text-2xl font-semibold tracking-tight text-balance sm:text-[28px]">{project.name}</h1>
          <StatusBadge status={project.status} stage={project.reviewStage} />
          {data.updateOf ? (
            <Badge variant="outline" className="h-6 border-info/40 bg-info/10 text-warn">
              update of #{data.updateOf.id}
            </Badge>
          ) : null}
          {project.isUpdate ? (
            <Badge variant="outline" className="h-6 border-info/40 bg-info/10 text-warn">
              Update, {project.baselineHours}h already approved
            </Badge>
          ) : null}
          {project.userBanned ? (
            <Badge variant="outline" className="h-6 border-bad/40 bg-bad/10 text-bad">
              Maker is banned
            </Badge>
          ) : null}
        </div>
        <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            by <SlackAvatar slackId={project.user.slackId} name={project.user.name} className="size-5 text-[10px]" />
            <Link to={`/users/${encodeURIComponent(project.user.slackId)}`} className="text-foreground underline-offset-4 hover:underline">
              {displayName(project.user)}
            </Link>{" "}
            <a href={`https://hackclub.slack.com/team/${encodeURIComponent(project.user.slackId)}`} target="_blank" rel="noopener noreferrer" className="font-mono text-xs text-faint hover:text-muted-foreground">
              {project.user.slackId}
            </a>
          </span>
          <span>#{project.id}</span>
          {project.submittedAt ? <span title={dateTime(project.submittedAt)}>submitted {ago(project.submittedAt)}</span> : null}
          {project.reviewedAt && project.reviewer ? (
            <span>
              last reviewed by {displayName(project.reviewer)} {ago(project.reviewedAt)}
            </span>
          ) : null}
        </p>
        {project.status === "submitted" ? (
          <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
            {own ? (
              <span className="inline-flex items-center gap-1.5 text-bad">
                <LockIcon className="size-3.5" /> This is your project, so someone else has to review it.
              </span>
            ) : heldByOther ? (
              <>
                <span className="inline-flex items-center gap-1.5 text-warn">
                  <LockIcon className="size-3.5" />
                  {claim?.name ?? claim?.slackId} claimed this {ago(claim?.at ?? null)}
                </span>
                <Button size="xs" variant="outline" onClick={takeOver}>
                  Take over
                </Button>
              </>
            ) : claim?.active ? (
              <span className="inline-flex items-center gap-1.5 text-ok">
                <LockIcon className="size-3.5" /> You're reviewing this in {project.reviewStage?.toUpperCase()}. The claim lasts {data.config.claimMinutes} minutes.
              </span>
            ) : claimError ? (
              <span className="text-bad">{claimError}</span>
            ) : null}
          </div>
        ) : null}
      </header>

      <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4">
          <FlagsBar flags={flags} dismissed={dismissed} loadingEvidence={evidence.loading} onToggle={(code) => setDismissed((d) => {
            const next = new Set(d)
            if (next.has(code)) next.delete(code)
            else next.add(code)
            return next
          })} />

          <Card
            title="Submission"
            actions={
              <Button variant="ghost" size="xs" onClick={() => loadEvidence(true)} disabled={evidence.loading}>
                <RefreshCwIcon data-icon="inline-start" className={cn(evidence.loading && "animate-spin")} />
                {evidence.loading ? "Checking" : ev ? `Checked ${ago(ev.fetchedAt)}` : "Check"}
              </Button>
            }
          >
            {project.isUpdate && project.updateNote ? (
              <div className="mb-4 rounded-lg border border-info/40 bg-info/10 px-3 py-2 text-sm">
                <p className="font-medium">What changed, from the maker</p>
                <p className="mt-1 whitespace-pre-line text-pretty">{project.updateNote}</p>
                <p className="mt-2 text-xs text-muted-foreground">
                  Approved for {project.baselineHours}h earlier. Enter only the hours tracked since then.
                </p>
              </div>
            ) : null}
            {project.description ? (
              <p className="mb-4 text-sm whitespace-pre-line text-pretty">{project.description}</p>
            ) : (
              <p className="mb-4 text-sm text-bad">No description.</p>
            )}
            <div className="divide-y divide-border">
              <CheckRow label="Code" href={project.codeUrl} check={ev ? ev.code : evidence.loading ? undefined : null} />
              <CheckRow label="Playable" href={project.demoUrl} check={ev ? ev.demo : evidence.loading ? undefined : null} />
            </div>
            <RepoFacts project={project} checks={ev ? ev.checks ?? null : evidence.loading ? undefined : null} loading={evidence.loading} />
            {ev?.package ? (
              <p className="mt-3 text-sm text-muted-foreground">
                {ev.package.registry} package <Mono>{ev.package.name}</Mono>:{" "}
                {ev.package.found ? (
                  <span className="text-ok">
                    {ev.package.version ?? "published"}
                    {ev.package.updatedAt ? `, updated ${date(ev.package.updatedAt)}` : ""}
                  </span>
                ) : ev.package.found === false ? (
                  <span className="text-bad">not found</span>
                ) : (
                  <span className="text-warn">{ev.package.error ?? "unknown"}</span>
                )}
              </p>
            ) : null}
            {evidence.error ? <p className="mt-3 text-sm text-bad">{evidence.error}</p> : null}
          </Card>

          <Panel>
            <Tabs defaultValue="repo" className="gap-0">
              <div className="border-b border-border px-3 py-2">
                <TabsList>
                  <TabsTrigger value="repo">Repo</TabsTrigger>
                  <TabsTrigger value="readme">README</TabsTrigger>
                </TabsList>
              </div>
              <TabsContent value="repo" className="p-4">
                <RepoPanel repo={repo} codeUrl={project.codeUrl} eventStart={data.config.eventStart} state={evidence} />
              </TabsContent>
              <TabsContent value="readme" className="p-4">
                {evidence.loading && !ev ? <Skeleton className="h-40 w-full bg-muted" /> : <ReadmePanel repo={repo} />}
              </TabsContent>
            </Tabs>
          </Panel>

          <Card
            title="Hackatime"
            actions={ev?.hackatime?.status === "ok" ? <span className="text-sm font-medium tabular-nums">{hours(round(ev.hackatime.totalSeconds / 3600))} tracked</span> : null}
          >
            {!project.hackatimeProjects.length ? (
              <p className="text-sm text-bad">No Hackatime projects listed.</p>
            ) : evidence.loading && !ev ? (
              <Skeleton className="h-16 w-full bg-muted" />
            ) : ev?.hackatime && ev.hackatime.status !== "ok" ? (
              <p className={cn("text-sm", ev.hackatime.status === "not_connected" ? "text-bad" : "text-warn")}>{ev.hackatime.error}</p>
            ) : (
              <ul className="grid gap-2 text-sm">
                {project.hackatimeProjects.map((name) => {
                  const shared = data.related.sharedHackatime.filter((r) => r.status !== "building")
                  const live = ev?.hackatime?.projects.find((p) => p.name === name)
                  return (
                    <li key={name} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                      <span className="min-w-0">
                        <Mono className="text-foreground">{name}</Mono>
                        {live?.first && live.last ? (
                          <span className="block text-xs text-faint">
                            {date(live.first)} to {date(live.last)}
                          </span>
                        ) : null}
                        {shared.length ? <span className="block text-xs text-warn">also on #{shared.map((r) => r.id).join(", #")}</span> : null}
                      </span>
                      <span className={cn("tabular-nums", live && live.seconds === 0 && "text-bad")}>{live ? hours(round(live.seconds / 3600)) : "-"}</span>
                    </li>
                  )
                })}
              </ul>
            )}
            <p className="mt-3 text-xs text-muted-foreground text-pretty">
              Live from Hackatime through the maker's connected account{data.config.eventStart ? `, counting from ${data.config.eventStart}` : ""}.
              {ev?.hackatime?.hackatimeUserId ? ` Hackatime user ID ${ev.hackatime.hackatimeUserId}.` : ""}
            </p>
            {project.usedAi !== null ? (
              <p className="mt-2 rounded-lg bg-muted px-3 py-2 text-[13px] text-pretty">
                <span className="font-medium">{project.usedAi ? "The maker says they used AI." : "The maker says they didn't use AI."}</span>
                {project.usedAi && project.aiUsage ? <span className="text-muted-foreground"> {project.aiUsage}</span> : null}
              </p>
            ) : null}
          </Card>

          <ScreenshotCard project={project} />

          <UnifiedCard push={unifiedPush} admin={me.data?.role === "admin"} onChange={setUnifiedPush} />

          <Card title="Maker">
            <dl className="grid gap-x-8 sm:grid-cols-2">
              <Field label="Joined tty">{date(data.maker.joinedAt)}</Field>
              <Field label="Approved so far">{hours(data.maker.balance.approved)}</Field>
              <Field label="Spent">{hours(data.maker.balance.spent)}</Field>
              <Field label="Available">{hours(data.maker.balance.available)}</Field>
            </dl>
            <div className="mt-3">
              <p className="mb-1.5 text-xs text-muted-foreground">Other tty projects</p>
              {data.maker.projects.length ? (
                <ul className="grid gap-1 text-sm">
                  {data.maker.projects.map((p) => (
                    <li key={p.id} className="flex items-center justify-between gap-3">
                      <Link to={`/review/${p.id}`} className="truncate underline-offset-4 hover:underline">
                        #{p.id} {p.name}
                      </Link>
                      <span className="flex flex-none items-center gap-2">
                        <StatusBadge status={p.status} className="h-5 border-0 bg-transparent px-0 text-xs" />
                        {p.status === "approved" ? <span className="tabular-nums">{hours(p.approvedHours)}</span> : null}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-faint">none</p>
              )}
              {otherApproved.length ? <p className="mt-2 text-xs text-faint">{otherApproved.length} approved before this one.</p> : null}
            </div>
          </Card>

          <Card title={`History (${data.history.length})`}>
            <History history={data.history} />
          </Card>
        </div>

        <aside ref={panelRef} className="grid grid-cols-[minmax(0,1fr)] gap-4 min-w-0 lg:sticky lg:top-4 lg:max-h-[calc(100svh-2rem)] lg:overflow-y-auto lg:pr-1">
          {project.status === "submitted" ? (
            <Panel className="pt-4">
              <div className="mb-3">
                <h2 className="text-base font-semibold">{stage === "t2" ? "T2 review" : "T1 review"}</h2>
                <p className="mt-0.5 text-xs text-muted-foreground text-pretty">
                  {stage === "t2"
                    ? "Final decision. Approving sets the hours, credits the maker and is what goes to Unified."
                    : "Check that it works and everything is in order. Approving sends it to T2, it doesn't grant hours."}
                </p>
              </div>
              {stage === "t2" && data.promotion ? (
                <div className="mb-3 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                  <p>
                    T1 approved by <span className="text-foreground">{displayName(data.promotion.reviewer)}</span> {ago(data.promotion.createdAt)}, checklist{" "}
                    {Object.values(data.promotion.checklist).filter(Boolean).length}/{CHECKLIST.length}.
                    {data.promotion.snapshot.dismissedFlags?.length ? ` Dismissed: ${data.promotion.snapshot.dismissedFlags.join(", ")}.` : ""}
                  </p>
                  {data.promotion.internalNote ? <p className="mt-1 whitespace-pre-line text-foreground/90">{data.promotion.internalNote}</p> : null}
                </div>
              ) : null}
              {own || heldByOther ? (
                <p className="mb-3 rounded-lg bg-muted px-3 py-2 text-sm text-muted-foreground">
                  {own ? "You can't review your own project." : "Someone else is reviewing this. Take it over to decide."}
                </p>
              ) : null}
              <fieldset disabled={!reviewable || busy} className="grid min-w-0 gap-4 disabled:opacity-60">
                {stage === "t1" ? (
                <div className="grid gap-3">
                  {(["Hard requirements", "Hours", "Eligibility and duplicates"] as const).map((group) => (
                    <div key={group}>
                      <p className="mb-1.5 text-xs font-medium tracking-wide text-faint uppercase">{group}</p>
                      <ul className="grid gap-1">
                        {CHECKLIST.filter((item) => item.group === group).map((item) => (
                          <li key={item.id}>
                            <label className="flex cursor-pointer gap-2.5 rounded-md px-1.5 py-1 hover:bg-muted/60" title={item.detail}>
                              <Checkbox
                                checked={Boolean(checks[item.id])}
                                onCheckedChange={(value) => setChecks((c) => ({ ...c, [item.id]: value === true }))}
                                className="mt-0.5"
                              />
                              <span className="min-w-0 text-sm leading-snug">
                                <span className="mr-1.5 inline-block w-4 text-right text-xs text-faint tabular-nums">{item.id <= 10 ? item.id % 10 : ""}</span>
                                {item.label}
                                {guidance ? <span className="block pl-[1.375rem] text-xs text-muted-foreground">{item.detail}</span> : null}
                              </span>
                            </label>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                  <div className="flex items-center justify-between text-xs text-faint">
                    <span className="tabular-nums">
                      {CHECKLIST.filter((i) => checks[i.id]).length} of {CHECKLIST.length} checked
                    </span>
                    <button type="button" className="underline-offset-4 hover:text-foreground hover:underline" onClick={() => setGuidance((g) => !g)}>
                      {guidance ? "Hide guidance" : "Show guidance"}
                    </button>
                  </div>
                </div>
                ) : null}

                <ToggleGroup
                  type="single"
                  variant="outline"
                  spacing={0}
                  value={verdict}
                  onValueChange={(value) => setVerdict((value || "") as Verdict | "")}
                  className="w-full"
                  aria-label="Decision"
                >
                  <ToggleGroupItem value="approved" className="flex-1 px-1.5 data-[state=on]:bg-ok/15 data-[state=on]:text-ok">
                    Approve <Kbd className="ml-0.5 hidden 2xl:inline-flex">a</Kbd>
                  </ToggleGroupItem>
                  <ToggleGroupItem value="changes" className="flex-1 px-1.5 data-[state=on]:bg-warn/15 data-[state=on]:text-warn">
                    Changes <Kbd className="ml-0.5 hidden 2xl:inline-flex">c</Kbd>
                  </ToggleGroupItem>
                  <ToggleGroupItem value="rejected" className="flex-1 px-1.5 data-[state=on]:bg-bad/15 data-[state=on]:text-bad">
                    Reject <Kbd className="ml-0.5 hidden 2xl:inline-flex">x</Kbd>
                  </ToggleGroupItem>
                  {stage === "t2" ? (
                    <ToggleGroupItem value="returned" className="flex-1 px-1.5 data-[state=on]:bg-warn/15 data-[state=on]:text-warn">
                      To T1 <Kbd className="ml-0.5 hidden 2xl:inline-flex">b</Kbd>
                    </ToggleGroupItem>
                  ) : null}
                </ToggleGroup>

                {verdict === "approved" && stage === "t2" ? (
                  <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
                    {project.challenge ? (
                      <div className="rounded-lg border border-info/40 bg-info/10 px-3 py-2 text-sm">
                        <p className="font-medium">Challenge: {project.challenge.title}</p>
                        {project.challenge.multiplier ? (
                          <p className="mt-1 text-xs text-muted-foreground">
                            Shipped in time, {project.challenge.multiplier}x. Approved hours stay as you enter them
                            {Number.isFinite(approved) && form.approvedHours && Number(form.challengeHours) >= 0 && form.challengeHours !== "" ? `; the maker is also credited ${hours(round(Math.min(approved, Number(form.challengeHours)) * (project.challenge.multiplier - 1) * (project.shellRate ?? 0)))} shells as a separate challenge bonus` : ""}. Only hours tracked from the challenge start to its end or the ship time earn it. Unified receives the real hours.
                          </p>
                        ) : (
                          <p className="mt-1 text-xs text-muted-foreground">Shipped after the deadline, so no multiplier applies.</p>
                        )}
                        {project.challenge.multiplier ? (
                          <div className="mt-2 grid gap-1.5">
                            <Label htmlFor="challenge-hours">Challenge hours</Label>
                            <Input id="challenge-hours" type="number" inputMode="decimal" min={0} max={1000} step={0.01} value={form.challengeHours} onChange={(e) => set("challengeHours")(e.target.value)} required />
                            <p className="text-xs text-muted-foreground">
                              {typeof windowSeconds === "number" ? "Prefilled from Hackatime for the challenge window. Edit it if the work doesn't match." : "Hackatime couldn't give a windowed number, so enter the hours tracked during the challenge."}
                            </p>
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                    <div className="grid grid-cols-2 gap-3">
                      <div className="grid gap-1.5">
                        <Label htmlFor="claimed-hours">Tracked hours</Label>
                        <Input id="claimed-hours" type="number" inputMode="decimal" min={0} max={1000} step={0.01} value={form.trackedHours} onChange={(e) => set("trackedHours")(e.target.value)} required />
                      </div>
                      <div className="grid gap-1.5">
                        <Label htmlFor="approved-hours">Approved hours</Label>
                        <Input
                          id="approved-hours"
                          ref={hoursRef}
                          type="number"
                          inputMode="decimal"
                          min={0}
                          max={Number.isFinite(claimed) && form.trackedHours ? claimed : 1000}
                          step={0.01}
                          value={form.approvedHours}
                          onChange={(e) => set("approvedHours")(e.target.value)}
                          aria-invalid={form.approvedHours !== "" && !hoursValid}
                          required
                        />
                      </div>
                      <div className="col-span-2 grid gap-1 text-xs text-muted-foreground">
                        <p>Tracked is what Hackatime counted since the event start. Approved can't be higher.</p>
                        <p>
                          {typeof project.shellRate === "number" ? `Locked rate: ${project.shellRate} shells per approved hour, set when the maker shipped.` : "No rate was locked in when this shipped, so the current base rate applies."}
                          {typeof project.shellRate === "number" && Number.isFinite(approved) && form.approvedHours ? ` This approval grants ${shells(round(approved * project.shellRate))}.` : ""}
                        </p>
                        {liveHackatime?.status === "not_connected" ? <p className="text-warn">The maker hasn't connected Hackatime, so nothing was prefilled.</p> : null}
                        {liveHackatime && liveHackatime.status !== "ok" ? (
                          <p className="text-warn">
                            {owner
                              ? "Hackatime can't confirm these hours. As an owner you can approve without a cap, and the approval is logged as uncapped."
                              : typeof project.claimedHours === "number"
                                ? `Hackatime can't confirm these hours, so you can approve at most ${hours(project.claimedHours)}, what it showed when this shipped. An owner has to approve more.`
                                : "Hackatime can't confirm these hours and gave no number when this shipped, so an owner has to approve it."}
                          </p>
                        ) : null}
                        {project.usedAi ? (
                          <p className="text-warn">
                            The maker declared AI use. AI-assisted work counts at one third at most
                            {Number.isFinite(claimed) && form.trackedHours ? `, so up to ${hours(round(claimed / 3))} of ${hours(round(claimed))} if it was all AI` : ""}.
                          </p>
                        ) : null}
                      </div>
                    </div>
                    <TextField id="ranges" label="Hackatime ranges" value={form.hackatimeRanges} onChange={set("hackatimeRanges")} required rows={2} hint="name M/D/YYYY-M/D/YYYY, one per Hackatime project. Check the dates." />
                    <TextField
                      id="features"
                      label="Technical features"
                      inputRef={featuresRef}
                      value={form.technicalNotes}
                      onChange={set("technicalNotes")}
                      required
                      rows={4}
                      placeholder="What was built: specific features, not a list of languages"
                      hint={`${features.length}/40 characters minimum${features && !featuresValid && features.length >= 40 ? ", and it can't repeat the description" : ""}`}
                    />
                    <TextField id="hours-reasoning" label="Hours reasoning" value={form.justification} onChange={set("justification")} required rows={2} placeholder="Why these hours fit the work" />
                    {deflated ? (
                      <TextField id="deflation" label={`Deflation reason (${round(claimed)}h to ${round(approved)}h)`} value={form.deflationReason} onChange={set("deflationReason")} required rows={2} />
                    ) : null}
                    {openDuplicate ? <TextField id="duplicate" label="Duplicate or update justification" value={form.duplicateJustification} onChange={set("duplicateJustification")} required rows={3} /> : null}
                    <TextField
                      id="age"
                      label="Age justification"
                      value={form.ageJustification}
                      onChange={set("ageJustification")}
                      rows={2}
                      hint={unifiedPush?.needsAgeJustification ? "Needed: the last Unified push was held until the final review has an age justification, e.g. the maker turned 19 between submission and review." : "Needed if the maker is 19 now, e.g. turned 19 between submission and review. Age isn't connected yet."}
                    />
                    <TextField id="additional" label="Additional justification" value={form.additionalJustification} onChange={set("additionalJustification")} rows={2} />
                  </div>
                ) : null}

                {verdict ? (
                  <>
                    {verdict === "changes" || verdict === "rejected" || (verdict === "approved" && stage === "t2") ? (
                      <TextField
                        id="note-to-maker"
                        label="Note to maker"
                        inputRef={noteRef}
                        value={form.noteToMaker}
                        onChange={set("noteToMaker")}
                        required={verdict !== "approved"}
                        max={1800}
                        rows={3}
                        hint={verdict === "rejected" ? "Shown on their projects page. Rejection is final, they can't ship this again." : "Shown on their projects page."}
                      />
                    ) : null}
                    <TextField
                      id="internal-note"
                      label="Internal note"
                      inputRef={internalRef}
                      value={form.internalNote}
                      onChange={set("internalNote")}
                      required={verdict === "returned"}
                      rows={2}
                      hint={verdict === "approved" && stage === "t1" ? "Only admins see this. The T2 reviewer sees it next to the decision." : "Only admins see this."}
                    />
                  </>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    Pick a decision. <Kbd>?</Kbd> shows the shortcuts.
                  </p>
                )}

                {verdict === "approved" && stage === "t2" ? (
                  <details className="rounded-lg border border-border bg-field text-xs">
                    <summary className="cursor-pointer px-3 py-2 text-muted-foreground hover:text-foreground">Justification preview</summary>
                    <div className="grid gap-2 border-t border-border px-3 py-2">
                      <p className="text-faint">This is the text that would go to the Airtable submission once the Unified sync is connected. Nothing is sent now.</p>
                      {preview.map(([field, value]) => (
                        <div key={field}>
                          <p className="text-faint">{field}</p>
                          <p className="whitespace-pre-line text-foreground/90">{value || <span className="text-bad">empty</span>}</p>
                        </div>
                      ))}
                    </div>
                  </details>
                ) : null}

                {problems.length && verdict ? (
                  <ul className="grid gap-0.5 text-xs text-muted-foreground">
                    {problems.map((p) => (
                      <li key={p}>To {verdict === "approved" ? "approve" : "send"}: {p}</li>
                    ))}
                  </ul>
                ) : null}
                {formError ? (
                  <p className="text-sm text-bad" role="alert">
                    {formError}
                  </p>
                ) : null}

                <Button
                  size="lg"
                  variant={verdict === "rejected" ? "destructive" : "default"}
                  disabled={!canSubmit}
                  onClick={trySubmit}
                  className="w-full"
                >
                  {busy
                    ? "Saving..."
                    : verdict === "approved"
                      ? stage === "t1"
                        ? "Approve, send to T2"
                        : hoursValid
                          ? `Approve ${hours(round(approved))}, final`
                          : "Approve, final"
                      : verdict === "changes"
                        ? "Request changes"
                        : verdict === "rejected"
                          ? "Reject"
                          : verdict === "returned"
                            ? "Send back to T1"
                            : "Decide"}
                  <Kbd className="ml-auto hidden bg-black/10 text-current sm:inline-flex">Ctrl Enter</Kbd>
                </Button>
              </fieldset>
            </Panel>
          ) : project.status === "approved" ? (
            <Panel className="pt-4">
              <h2 className="text-base font-semibold">Approved for {hours(project.approvedHours)}, {shells(project.approvedShells ?? 0)}</h2>
              <p className="mt-1 text-sm text-muted-foreground text-pretty">
                {project.reviewer ? `By ${displayName(project.reviewer)} ${ago(project.reviewedAt)}. ` : ""}
                To change the hours, revert it to review and approve it again. Reverting takes the hours off their balance, so it fails if they've spent them.
              </p>
              {project.makerNote ? <p className="mt-3 rounded-lg bg-muted px-3 py-2 text-sm whitespace-pre-line">{project.makerNote}</p> : null}
              <Button variant="outline" className="mt-4 w-full" onClick={() => setRevertOpen(true)} disabled={own}>
                <Undo2Icon data-icon="inline-start" />
                Revert to review
              </Button>
              {own ? <p className="mt-2 text-xs text-faint">You can't revert your own project.</p> : null}
            </Panel>
          ) : (
            <Panel className="pt-4">
              <h2 className="text-base font-semibold">
                {project.status === "changes" ? "Waiting for changes" : project.status === "rejected" ? "Rejected" : "Not submitted"}
              </h2>
              <p className="mt-1 text-sm text-muted-foreground text-pretty">
                {project.status === "building"
                  ? "The maker hasn't shipped this for review."
                  : "It comes back to the queue when the maker resubmits from their projects page."}
              </p>
              {project.makerNote ? (
                <div className="mt-3 rounded-lg bg-muted px-3 py-2 text-sm">
                  <p className="text-xs text-faint">Note to maker</p>
                  <p className="whitespace-pre-line">{project.makerNote}</p>
                </div>
              ) : null}
              {project.status === "rejected" && me.data?.role === "admin" ? (
                <Button
                  variant="outline"
                  className="mt-4 w-full"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true)
                    try {
                      await post(`/api/admin/review/allow-reship?id=${encodeURIComponent(project.id)}`, {})
                      toast.success(`${project.name} can be shipped again`)
                      reload()
                    } catch (err) {
                      toast.error("Couldn't reopen", { description: err instanceof Error ? err.message : String(err) })
                    } finally {
                      setBusy(false)
                    }
                  }}
                >
                  <Undo2Icon data-icon="inline-start" />
                  Allow reship
                </Button>
              ) : null}
            </Panel>
          )}
        </aside>
      </div>

      <Dialog open={confirmReject} onOpenChange={(open) => !busy && setConfirmReject(open)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Reject {project.name}?</DialogTitle>
            <DialogDescription>
              Rejection is for ineligible work, duplicates and fraud. If the maker can fix it, request changes instead. They'll see your note.
            </DialogDescription>
          </DialogHeader>
          <blockquote className="rounded-lg border border-border bg-muted/50 px-3 py-2 text-sm whitespace-pre-line">{form.noteToMaker}</blockquote>
          {formError ? <p className="text-sm text-bad">{formError}</p> : null}
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmReject(false)} disabled={busy}>
              Cancel
            </Button>
            <Button variant="destructive" onClick={() => submit("rejected")} disabled={busy}>
              {busy ? "Rejecting..." : "Reject project"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={revertOpen} onOpenChange={(open) => !busy && setRevertOpen(open)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Revert {project.name} to review?</DialogTitle>
            <DialogDescription>
              {shells(project.approvedShells ?? 0)} comes off {displayName(project.user)}'s balance ({shells(data.maker.balance.available)} available now) and the project goes back to T2 review, claimed by you. This fails if they've already spent it.
            </DialogDescription>
          </DialogHeader>
          <TextField id="revert-reason" label="Reason" value={form.internalNote} onChange={set("internalNote")} required rows={3} hint="Internal, kept in the review history." />
          {formError ? <p className="text-sm text-bad">{formError}</p> : null}
          <DialogFooter>
            <Button variant="outline" onClick={() => setRevertOpen(false)} disabled={busy}>
              Cancel
            </Button>
            <Button onClick={() => submit("reverted")} disabled={busy || !form.internalNote.trim()}>
              {busy ? "Reverting..." : "Revert"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={shortcuts} onOpenChange={setShortcuts}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Keyboard shortcuts</DialogTitle>
            <DialogDescription>Off while you're typing in a field, except Ctrl+Enter and Esc.</DialogDescription>
          </DialogHeader>
          <dl className="grid gap-2 text-sm">
            {SHORTCUTS.map(([keys, what]) => (
              <div key={keys} className="flex items-center justify-between gap-4">
                <dt>
                  <Kbd>{keys}</Kbd>
                </dt>
                <dd className="text-right text-muted-foreground">{what}</dd>
              </div>
            ))}
          </dl>
        </DialogContent>
      </Dialog>

    </>
  )
}

import * as React from "react"
import { cn } from "cn"
import { AlertCircleIcon, ChevronLeftIcon, ChevronRightIcon, InboxIcon, RotateCwIcon, SearchIcon } from "lucide-react"
import { Badge } from "@/admin/components/ui/badge"
import { Button } from "@/admin/components/ui/button"
import { Card, CardContent } from "@/admin/components/ui/card"
import { Input } from "@/admin/components/ui/input"
import { Skeleton } from "@/admin/components/ui/skeleton"
import { Link } from "@/admin/lib/router"
import type { ApiError, UserRef } from "@/admin/lib/api"
import { displayName, safeHref } from "@/admin/lib/format"

const STATUS_TONE: Record<string, string> = {
  submitted: "bg-warn",
  pending: "bg-warn",
  changes: "bg-info",
  approved: "bg-ok",
  fulfilled: "bg-ok",
  rejected: "bg-bad",
  building: "bg-faint",
  cancelled: "bg-faint",
  failed: "bg-bad",
  sent: "bg-ok",
  sending: "bg-warn",
  dry_run: "bg-info",
}

const STATUS_LABEL: Record<string, string> = {
  submitted: "In review",
  changes: "Changes requested",
  building: "Building",
  approved: "Approved",
  rejected: "Rejected",
  pending: "Pending",
  fulfilled: "Fulfilled",
  cancelled: "Cancelled",
  failed: "Failed",
  sent: "Sent",
  sending: "Sending",
  dry_run: "Dry run",
}

export function StatusBadge({ status, stage, className }: { status: string; stage?: string | null; className?: string }) {
  return (
    <Badge
      variant="outline"
      className={cn("h-6 gap-1.5 rounded-full border-border bg-muted px-2.5 font-medium text-muted-foreground", status === "cancelled" && "text-faint", className)}
    >
      <span className={cn("size-1.5 rounded-full", STATUS_TONE[status] ?? "bg-faint")} aria-hidden="true" />
      {STATUS_LABEL[status] ?? status}
      {status === "submitted" && stage ? <span className="text-faint">{stage.toUpperCase()}</span> : null}
    </Badge>
  )
}

export function PageHeader({ title, description, actions }: { title: string; description?: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div className="min-w-0">
        <h1 className="text-2xl font-semibold tracking-tight text-balance sm:text-[28px]">{title}</h1>
        {description ? <p className="mt-1.5 max-w-prose text-sm text-muted-foreground text-pretty">{description}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  )
}

export function SearchBox({ value, onChange, placeholder }: { value: string; onChange: (value: string) => void; placeholder: string }) {
  const [draft, setDraft] = React.useState(value)
  React.useEffect(() => setDraft(value), [value])
  React.useEffect(() => {
    if (draft === value) return
    const timer = window.setTimeout(() => onChange(draft.trim()), 300)
    return () => window.clearTimeout(timer)
  }, [draft, value, onChange])
  return (
    <div className="relative w-full sm:w-72">
      <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-faint" aria-hidden="true" />
      <Input
        type="search"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        className="h-9 pl-8"
      />
    </div>
  )
}

export function Toolbar({ children }: { children: React.ReactNode }) {
  return <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">{children}</div>
}

export function Panel({ className, children }: { className?: string; children: React.ReactNode }) {
  return <div className={cn("overflow-hidden rounded-xl border border-border bg-card", className)}>{children}</div>
}

export function Mono({ children, className }: { children: React.ReactNode; className?: string }) {
  return <span className={cn("font-mono text-[12.5px] text-muted-foreground", className)}>{children}</span>
}

export function UserLink({ user, showId = false }: { user: UserRef; showId?: boolean }) {
  return (
    <span className="flex min-w-0 flex-col">
      <Link to={`/users/${encodeURIComponent(user.slackId)}`} className="truncate font-medium text-foreground underline-offset-4 hover:underline">
        {displayName(user)}
      </Link>
      {showId && user.name ? <Mono className="text-[11.5px] text-faint">{user.slackId}</Mono> : null}
    </span>
  )
}

export function Stat({ label, value, hint, to }: { label: string; value: React.ReactNode; hint?: React.ReactNode; to?: string }) {
  const body = (
    <Card size="sm" className={cn("h-full gap-1 ring-border", to && "transition-colors hover:bg-muted/60")}>
      <CardContent className="flex h-full flex-col gap-1">
        <span className="text-[13px] text-muted-foreground">{label}</span>
        <span className="text-[28px] leading-none font-semibold tracking-tight tabular-nums">{value}</span>
        {hint ? <span className="mt-auto pt-1 text-xs text-faint">{hint}</span> : null}
      </CardContent>
    </Card>
  )
  return to ? (
    <Link to={to} className="block rounded-xl focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
      {body}
    </Link>
  ) : (
    body
  )
}

export function Pager({ offset, total, pageSize, onChange }: { offset: number; total: number; pageSize: number; onChange: (offset: number) => void }) {
  if (total <= pageSize && offset === 0) return null
  const end = Math.min(offset + pageSize, total)
  return (
    <div className="flex items-center justify-between gap-3 border-t border-border px-3 py-2.5 text-sm text-muted-foreground">
      <span className="tabular-nums">
        {total ? offset + 1 : 0}-{end} of {total}
      </span>
      <div className="flex gap-1.5">
        <Button variant="outline" size="sm" disabled={offset === 0} onClick={() => onChange(Math.max(0, offset - pageSize))}>
          <ChevronLeftIcon data-icon="inline-start" />
          Prev
        </Button>
        <Button variant="outline" size="sm" disabled={end >= total} onClick={() => onChange(offset + pageSize)}>
          Next
          <ChevronRightIcon data-icon="inline-end" />
        </Button>
      </div>
    </div>
  )
}

export function Empty({ title, children, icon: Icon = InboxIcon }: { title: string; children?: React.ReactNode; icon?: React.ComponentType<{ className?: string }> }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-14 text-center">
      <span className="grid size-10 place-items-center rounded-full bg-muted text-faint">
        <Icon className="size-5" />
      </span>
      <p className="font-medium">{title}</p>
      {children ? <p className="max-w-sm text-sm text-muted-foreground text-pretty">{children}</p> : null}
    </div>
  )
}

export function Failure({ error, onRetry }: { error: ApiError; onRetry?: () => void }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 px-6 py-14 text-center" role="alert">
      <span className="grid size-10 place-items-center rounded-full bg-destructive/15 text-destructive">
        <AlertCircleIcon className="size-5" />
      </span>
      <p className="font-medium">Couldn't load this</p>
      <p className="max-w-sm text-sm text-muted-foreground">{error.message}</p>
      {onRetry ? (
        <Button variant="outline" size="sm" onClick={onRetry}>
          <RotateCwIcon data-icon="inline-start" />
          Try again
        </Button>
      ) : null}
    </div>
  )
}

export function RowsSkeleton({ rows = 6, columns = 5 }: { rows?: number; columns?: number }) {
  return (
    <div className="divide-y divide-border" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center gap-4 px-3 py-3.5">
          {Array.from({ length: columns }, (_, j) => (
            <Skeleton key={j} className={cn("h-4 bg-muted", j === 0 ? "w-40 flex-none" : "flex-1")} />
          ))}
        </div>
      ))}
    </div>
  )
}

export function Section({
  title,
  description,
  actions,
  children,
  className,
  bodyClassName,
}: {
  title: React.ReactNode
  description?: React.ReactNode
  actions?: React.ReactNode
  children: React.ReactNode
  className?: string
  bodyClassName?: string
}) {
  return (
    <Panel className={cn("flex flex-col", className)}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 border-b border-border px-4 py-3">
        <div className="min-w-0">
          <h2 className="text-sm font-medium">{title}</h2>
          {description ? <p className="mt-0.5 text-xs text-muted-foreground text-pretty">{description}</p> : null}
        </div>
        {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
      </div>
      <div className={cn("flex-1 p-4", bodyClassName)}>{children}</div>
    </Panel>
  )
}

export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: readonly (readonly [T, string])[]; onChange: (value: T) => void; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex h-8 items-center rounded-lg bg-muted p-0.5">
      {options.map(([key, text]) => (
        <button
          key={key}
          type="button"
          role="radio"
          aria-checked={value === key}
          onClick={() => onChange(key)}
          className={cn(
            "h-7 rounded-md px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring",
            value === key && "bg-background text-foreground shadow-sm",
          )}
        >
          {text}
        </button>
      ))}
    </div>
  )
}

export function ChangeText({ change, period }: { change: { kind: "up" | "down" | "flat" | "new"; pct: number | null }; period: string }) {
  if (change.kind === "new") return <span className="text-ok">new, none the {period} before</span>
  if (change.kind === "flat") return <span className="text-faint">flat on the {period} before</span>
  return (
    <span className={change.kind === "up" ? "text-ok" : "text-bad"}>
      {change.kind === "up" ? "+" : ""}
      {change.pct}% <span className="text-faint">on the {period} before</span>
    </span>
  )
}

const FURTHEST: Record<string, [string, string | null]> = {
  approved: ["approved", null],
  t2: ["submitted", "t2"],
  t1: ["submitted", "t1"],
  changes: ["changes", null],
  rejected: ["rejected", null],
  building: ["building", null],
}

export function FurthestBadge({ furthest, className }: { furthest: string; className?: string }) {
  const found = FURTHEST[furthest]
  if (!found) return <span className={cn("text-sm text-faint", className)}>No project</span>
  return <StatusBadge status={found[0]} stage={found[1]} className={cn("h-5 border-0 bg-transparent px-0 text-xs", className)} />
}

export function Yes({ value, yes = "Yes", no = "No" }: { value: boolean; yes?: string; no?: string }) {
  return <span className={value ? "text-foreground" : "text-faint"}>{value ? yes : no}</span>
}

export function ExternalLink({ href: raw, children }: { href: string; children: React.ReactNode }) {
  const href = safeHref(raw)
  if (!href) return <span className="text-faint">{children}</span>
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
      {children}
    </a>
  )
}

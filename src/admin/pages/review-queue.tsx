import * as React from "react"
import { cn } from "cn"
import { ClipboardCheckIcon, LockIcon } from "lucide-react"
import { Badge } from "@/admin/components/ui/badge"
import { Button } from "@/admin/components/ui/button"
import { Kbd } from "@/admin/components/ui/kbd"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/admin/components/ui/table"
import { Tabs, TabsList, TabsTrigger } from "@/admin/components/ui/tabs"
import { Empty, Failure, PageHeader, Panel, RowsSkeleton, SearchBox, StatusBadge, Toolbar } from "@/admin/components/common"
import { toast } from "sonner"
import { ApiError, post, query, useResource } from "@/admin/lib/api"
import { ago, date, displayName, hours } from "@/admin/lib/format"
import type { Queue, QueueRow, QueueTab } from "@/admin/lib/review"
import { Link, navigate, useQueryState } from "@/admin/lib/router"

const TABS: [QueueTab, string][] = [
  ["t1", "T1 review"],
  ["t2", "T2 review"],
  ["changes", "Changes requested"],
  ["approved", "Approved"],
  ["rejected", "Rejected"],
  ["all", "All"],
]

function typing(target: EventTarget | null) {
  return target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
}

export function FlagBadges({ flags, limit = 3 }: { flags: QueueRow["flags"]; limit?: number }) {
  if (!flags.length) return <span className="text-faint">-</span>
  const sorted = [...flags].sort((a, b) => (a.level === b.level ? 0 : a.level === "blocking" ? -1 : 1))
  return (
    <span className="flex flex-wrap gap-1">
      {sorted.slice(0, limit).map((flag) => (
        <Badge
          key={flag.code}
          variant="outline"
          title={flag.title}
          className={cn("max-w-56 justify-start", flag.level === "blocking" ? "border-bad/40 bg-bad/10 text-bad" : "border-warn/40 bg-warn/10 text-warn")}
        >
          <span className="truncate">{flag.title}</span>
        </Badge>
      ))}
      {sorted.length > limit ? <Badge variant="outline" className="text-muted-foreground">+{sorted.length - limit}</Badge> : null}
    </span>
  )
}

function ClaimCell({ row, viewer }: { row: QueueRow; viewer: string }) {
  if (!row.claim?.active) return <span className="text-faint">-</span>
  const mine = row.claim.slackId === viewer
  return (
    <span className={cn("inline-flex items-center gap-1.5", mine ? "text-ok" : "text-muted-foreground")}>
      <LockIcon className="size-3.5" aria-hidden="true" />
      {mine ? "you" : row.claim.name ?? row.claim.slackId}
    </span>
  )
}

export function ReviewQueuePage() {
  const [tab, setTab] = useQueryState("tab", "t1")
  const [q, setQ] = useQueryState("q")
  const [flagged, setFlagged] = useQueryState("flagged")
  const [unclaimed, setUnclaimed] = useQueryState("unclaimed")
  const [dmFailed, setDmFailed] = useQueryState("dm")
  const [claiming, setClaiming] = React.useState(false)
  const status = (TABS.some(([key]) => key === tab) ? tab : "t1") as QueueTab
  const inQueue = status === "t1" || status === "t2"
  const { data, error, loading, reload } = useResource<Queue>(query("/api/admin/reviews", { tab: status, q, flagged, unclaimed, dm: dmFailed }))
  const me = useResource<{ admin: { slackId: string } }>("/api/admin/me")
  const viewer = me.data?.admin.slackId ?? ""
  const [cursor, setCursor] = React.useState(0)
  const rows = data?.projects ?? []
  const rowRefs = React.useRef<(HTMLTableRowElement | null)[]>([])
  const searchRef = React.useRef<HTMLDivElement>(null)

  React.useEffect(() => setCursor(0), [status, q, flagged, unclaimed, dmFailed])

  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || typing(event.target)) return
      if (document.querySelector("[role=dialog]")) return
      if (event.key === "j" || event.key === "ArrowDown") {
        event.preventDefault()
        setCursor((c) => Math.min(c + 1, Math.max(rows.length - 1, 0)))
      } else if (event.key === "k" || event.key === "ArrowUp") {
        event.preventDefault()
        setCursor((c) => Math.max(c - 1, 0))
      } else if (event.key === "Enter" && rows[cursor]) {
        event.preventDefault()
        navigate(`/review/${rows[cursor].id}`)
      } else if (event.key === "/") {
        event.preventDefault()
        searchRef.current?.querySelector("input")?.focus()
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [rows, cursor])

  React.useEffect(() => {
    rowRefs.current[cursor]?.scrollIntoView({ block: "nearest" })
  }, [cursor])

  return (
    <>
      <PageHeader
        title="Review"
        description={
          <>
            T1 checks that it works and is in order, T2 sets the hours and makes the final call. Oldest first. <Kbd>j</Kbd> <Kbd>k</Kbd> to move, <Kbd>Enter</Kbd> to open,{" "}
            <Kbd>/</Kbd> to search.
          </>
        }
        actions={
          inQueue ? (
            <Button
              disabled={claiming}
              onClick={async () => {
                setClaiming(true)
                try {
                  const next = await post<{ id: string | null }>("/api/admin/review/claim-next", { stage: status })
                  if (next.id) navigate(`/review/${next.id}`)
                  else toast.info(`Nothing in ${status.toUpperCase()} is free to claim right now`)
                } catch (err) {
                  toast.error("Couldn't claim", { description: err instanceof ApiError ? err.message : String(err) })
                } finally {
                  setClaiming(false)
                }
              }}
            >
              <ClipboardCheckIcon data-icon="inline-start" />
              Claim next {status.toUpperCase()}
            </Button>
          ) : null
        }
      />
      <Tabs value={status} onValueChange={(value) => setTab(value)} className="mb-4">
        <div className="-mx-1 overflow-x-auto px-1 pb-1 no-scrollbar">
          <TabsList>
            {TABS.map(([key, label]) => (
              <TabsTrigger key={key} value={key} className="gap-1.5 px-2.5">
                {label}
                <span className="text-xs text-faint tabular-nums">{data?.counts[key] ?? ""}</span>
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
      </Tabs>
      <Toolbar>
        <div ref={searchRef} className="w-full sm:w-auto">
          <SearchBox value={q} onChange={setQ} placeholder="Search name, maker, repo or #id" />
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant={flagged ? "secondary" : "outline"} size="sm" aria-pressed={Boolean(flagged)} onClick={() => setFlagged(flagged ? "" : "1")}>
            Has flags
          </Button>
          <Button variant={unclaimed ? "secondary" : "outline"} size="sm" aria-pressed={Boolean(unclaimed)} onClick={() => setUnclaimed(unclaimed ? "" : "1")}>
            Unclaimed only
          </Button>
          <Button variant={dmFailed ? "secondary" : "outline"} size="sm" aria-pressed={Boolean(dmFailed)} onClick={() => setDmFailed(dmFailed ? "" : "failed")}>
            DM failed
          </Button>
        </div>
      </Toolbar>
      <Panel>
        {error && !data ? (
          <Failure error={error} onRetry={reload} />
        ) : !data ? (
          <RowsSkeleton columns={6} />
        ) : !rows.length ? (
          <Empty title={q || flagged || unclaimed || dmFailed ? "No matches" : inQueue ? `The ${status.toUpperCase()} queue is empty` : "Nothing here"} icon={ClipboardCheckIcon}>
            {q || flagged || unclaimed || dmFailed ? "Try clearing the filters." : status === "t1" ? "Projects show up here when makers ship them for review." : status === "t2" ? "Projects show up here once they pass T1." : null}
          </Empty>
        ) : (
          <Table className={cn(loading && "opacity-60")}>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead >Project</TableHead>
                <TableHead className="hidden md:table-cell">Maker</TableHead>
                <TableHead className="text-right">Tracked</TableHead>
                <TableHead>{inQueue ? "Waiting" : "Updated"}</TableHead>
                <TableHead>Flags</TableHead>
                <TableHead className="hidden lg:table-cell">Claimed by</TableHead>
                {status === "approved" ? <TableHead className="hidden xl:table-cell">Unified</TableHead> : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row, i) => (
                <TableRow
                  key={row.id}
                  ref={(el) => {
                    rowRefs.current[i] = el
                  }}
                  data-state={i === cursor ? "selected" : undefined}
                  className="cursor-pointer"
                  onClick={(event) => {
                    if ((event.target as HTMLElement).closest("a")) return
                    navigate(`/review/${row.id}`)
                  }}
                >
                  <TableCell className="max-w-[18rem]">
                    <Link to={`/review/${row.id}`} className="block truncate font-medium underline-offset-4 hover:underline">
                      {row.name}
                    </Link>
                    <span className="flex items-center gap-2 text-xs text-faint">
                      #{row.id}
                      {!inQueue ? <StatusBadge status={row.status} stage={row.reviewStage} className="h-5 border-0 bg-transparent px-0 text-xs" /> : null}
                      {inQueue && row.fastPass ? (
                        <Badge variant="outline" className="h-5 border-ok/40 bg-ok/10 text-ok" title={`${row.claimedHours}h tracked hours claimed`}>
                          fast pass
                        </Badge>
                      ) : null}
                      {row.updateOf ? <span className="text-info">update of #{row.updateOf}</span> : null}
                      {row.isUpdate ? <span className="text-info">update, {row.baselineHours}h before</span> : null}
                      {row.userBanned ? <span className="text-bad">banned maker</span> : null}
                      {row.dmFailed ? <span className="text-bad">DM failed</span> : null}
                      <span className="md:hidden">{displayName(row.user)}</span>
                    </span>
                  </TableCell>
                  <TableCell className="hidden md:table-cell">
                    <span className="flex flex-col">
                      <Link to={`/users/${encodeURIComponent(row.user.slackId)}`} className="underline-offset-4 hover:underline">
                        {displayName(row.user)}
                      </Link>
                      <a
                        href={`https://hackclub.slack.com/team/${encodeURIComponent(row.user.slackId)}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-mono text-[11.5px] text-faint hover:text-muted-foreground"
                      >
                        {row.user.slackId}
                      </a>
                    </span>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {row.status === "approved" ? (
                      <span title="approved">{hours(row.approvedHours)}</span>
                    ) : row.trackedHours !== null ? (
                      hours(row.trackedHours)
                    ) : (
                      <span className="text-faint">-</span>
                    )}
                  </TableCell>
                  <TableCell className="text-muted-foreground" title={date(row.submittedAt ?? row.updatedAt)}>
                    {inQueue ? ago(row.submittedAt ?? row.updatedAt).replace(/ ago$/, "") : ago(row.reviewedAt ?? row.updatedAt)}
                  </TableCell>
                  <TableCell className="whitespace-normal">
                    <FlagBadges flags={row.flags} limit={2} />
                    {!row.evidenceChecked && row.status === "submitted" ? <span className="mt-1 block text-[11px] text-faint">repo not checked yet</span> : null}
                  </TableCell>
                  <TableCell className="hidden lg:table-cell">
                    <ClaimCell row={row} viewer={viewer} />
                  </TableCell>
                  {status === "approved" ? <TableCell className="hidden text-faint xl:table-cell">not connected</TableCell> : null}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Panel>
    </>
  )
}

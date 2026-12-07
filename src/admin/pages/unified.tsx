import * as React from "react"
import { cn } from "cn"
import { toast } from "sonner"
import { RotateCwIcon, SendIcon } from "lucide-react"
import { Button } from "@/admin/components/ui/button"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/admin/components/ui/table"
import { Tabs, TabsList, TabsTrigger } from "@/admin/components/ui/tabs"
import { Empty, Failure, Mono, PageHeader, Panel, RowsSkeleton, StatusBadge } from "@/admin/components/common"
import { post, useResource, type UnifiedOverview, type UnifiedPush } from "@/admin/lib/api"
import { ago, count, dateTime } from "@/admin/lib/format"
import { Link, useQueryState } from "@/admin/lib/router"

const TABS = [
  ["failed", "Failed"],
  ["pending", "Waiting"],
  ["sent", "Sent"],
  ["all", "All"],
] as const

export function RetryPush({ push, onDone, size = "xs" }: { push: UnifiedPush; onDone: (push: UnifiedPush) => void; size?: "xs" | "sm" }) {
  const [busy, setBusy] = React.useState(false)
  if (push.status === "sent" || push.status === "sending") return null
  return (
    <Button
      variant="outline"
      size={size}
      disabled={busy}
      onClick={async () => {
        setBusy(true)
        try {
          const result = await post<{ push: UnifiedPush }>(`/api/admin/unified/retry?id=${encodeURIComponent(push.projectId)}`, {})
          toast.success(`Queued ${push.projectName ?? `#${push.projectId}`} again`)
          onDone(result.push)
        } catch (err) {
          toast.error("Couldn't retry", { description: err instanceof Error ? err.message : String(err) })
        } finally {
          setBusy(false)
        }
      }}
    >
      <RotateCwIcon data-icon="inline-start" className={cn(busy && "animate-spin")} />
      Retry
    </Button>
  )
}

export function UnifiedPage() {
  const [tab, setTab] = useQueryState("status", "failed")
  const { data, error, loading, reload } = useResource<UnifiedOverview>("/api/admin/unified")
  const [changed, setChanged] = React.useState<Record<string, UnifiedPush>>({})
  React.useEffect(() => setChanged({}), [data])
  const pushes = (data?.pushes ?? []).map((p) => changed[p.projectId] ?? p)
  const tally = (key: string) => pushes.filter((p) => (key === "all" ? true : key === "pending" ? p.status === "pending" || p.status === "dry_run" || p.status === "sending" : p.status === key)).length
  const shown = pushes.filter((p) => (tab === "all" ? true : tab === "pending" ? ["pending", "dry_run", "sending"].includes(p.status) : p.status === tab))

  return (
    <>
      <PageHeader
        title="Unified"
        description="Every T2 approval is queued here and sent to the Unified YSWS base. Failed pushes need a fix, then a retry."
        actions={
          <Button variant="outline" size="sm" onClick={reload} disabled={loading}>
            <RotateCwIcon data-icon="inline-start" className={cn(loading && "animate-spin")} />
            Refresh
          </Button>
        }
      />
      {data && data.config.waiting ? <p className="mb-4 rounded-lg border border-warn/30 bg-warn/10 px-3 py-2 text-sm text-warn">{data.config.waiting}</p> : null}
      {data && data.config.dryRun ? <p className="mb-4 rounded-lg border border-info/30 bg-info/10 px-3 py-2 text-sm text-info">Dry run: pushes are checked but nothing is sent.</p> : null}
      <Tabs value={tab} onValueChange={setTab} className="mb-4">
        <div className="-mx-1 overflow-x-auto px-1 pb-1 no-scrollbar">
          <TabsList>
            {TABS.map(([key, label]) => (
              <TabsTrigger key={key} value={key} className="gap-1.5 px-3">
                {label}
                {data ? <span className="text-xs text-faint tabular-nums">{count(tally(key))}</span> : null}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
      </Tabs>
      <Panel>
        {error && !data ? (
          <Failure error={error} onRetry={reload} />
        ) : !data ? (
          <RowsSkeleton columns={4} />
        ) : !shown.length ? (
          <Empty title={tab === "failed" ? "No failed pushes" : "Nothing here"} icon={SendIcon}>
            {tab === "failed" ? "Every approval that was sent went through." : null}
          </Empty>
        ) : (
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="pl-4">Project</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="hidden text-right sm:table-cell">Attempts</TableHead>
                <TableHead className="hidden md:table-cell">Updated</TableHead>
                <TableHead className="pr-4 text-right">
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map((p) => (
                <TableRow key={p.projectId} className="align-top">
                  <TableCell className="max-w-[26rem] pl-4 whitespace-normal">
                    <Link to={`/review/${p.projectId}`} className="font-medium underline-offset-4 hover:underline">
                      {p.projectName ?? `Project #${p.projectId}`}
                    </Link>
                    <span className="block text-xs text-faint">
                      #{p.projectId}
                      {p.maker ? ` by ${p.maker}` : ""}
                      {p.airtableRecordId ? (
                        <>
                          , record <Mono className="text-[11px]">{p.airtableRecordId}</Mono>
                        </>
                      ) : null}
                    </span>
                    {p.lastError ? <p className={cn("mt-1 text-xs text-pretty", p.status === "failed" ? "text-bad" : "text-muted-foreground")}>{p.lastError}</p> : null}
                  </TableCell>
                  <TableCell>
                    <StatusBadge status={p.status} />
                  </TableCell>
                  <TableCell className="hidden text-right tabular-nums sm:table-cell">{p.attempts}</TableCell>
                  <TableCell className="hidden text-muted-foreground md:table-cell" title={dateTime(p.updatedAt)}>
                    {ago(p.updatedAt)}
                  </TableCell>
                  <TableCell className="pr-4 text-right">
                    <RetryPush push={p} onDone={(next) => setChanged((c) => ({ ...c, [p.projectId]: { ...p, ...next } }))} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Panel>
    </>
  )
}

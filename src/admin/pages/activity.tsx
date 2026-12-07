import { ActivityList } from "@/admin/components/activity-list"
import { Failure, PageHeader, Pager, Panel, RowsSkeleton } from "@/admin/components/common"
import { query, useResource, type LogEntry, type Paged } from "@/admin/lib/api"
import { useQueryState } from "@/admin/lib/router"

export function ActivityPage() {
  const [offset, setOffset] = useQueryState("offset", "0")
  const { data, error, reload } = useResource<{ entries: LogEntry[] } & Paged>(query("/api/admin/activity", { offset: Number(offset) || 0 }))
  return (
    <>
      <PageHeader title="Activity" description="Every review decision and order change made in this panel, newest first." />
      <Panel>
        {error && !data ? (
          <Failure error={error} onRetry={reload} />
        ) : !data ? (
          <RowsSkeleton rows={8} columns={2} />
        ) : (
          <>
            <ActivityList entries={data.entries} />
            <Pager offset={Number(offset) || 0} total={data.total} pageSize={data.pageSize} onChange={(n) => setOffset(String(n))} />
          </>
        )}
      </Panel>
    </>
  )
}

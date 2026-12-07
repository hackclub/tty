import { cn } from "cn"
import { ArrowRightIcon, CheckCircle2Icon } from "lucide-react"
import { Card, CardContent } from "@/admin/components/ui/card"
import { Skeleton } from "@/admin/components/ui/skeleton"
import { ActivityList } from "@/admin/components/activity-list"
import { ChangeText, Failure, PageHeader, Panel, Section, Segmented } from "@/admin/components/common"
import { DayChart } from "@/admin/components/lazy-charts"
import { useResource, type Attention, type Dashboard, type Metric } from "@/admin/lib/api"
import { ago, count, hours, shells, waited } from "@/admin/lib/format"
import { Link, useQueryState } from "@/admin/lib/router"
import { LiabilityPanel, useLiability } from "@/admin/pages/traffic"

const RANGES = [
  ["7d", "7 days"],
  ["30d", "30 days"],
] as const

const TREND = [
  { key: "signups", label: "Signups", color: "var(--chart-1)" },
  { key: "shipped", label: "Shipped", color: "var(--chart-2)" },
]

function value(metric: Metric) {
  if (metric.unit === "hours") return hours(metric.value)
  if (metric.unit === "shells") return shells(metric.value)
  return count(metric.value)
}

function MetricTile({ metric, period }: { metric: Metric; period: string }) {
  return (
    <Card size="sm" className="h-full gap-1 ring-border">
      <CardContent className="flex h-full flex-col gap-1">
        <span className="text-[13px] text-muted-foreground">{metric.label}</span>
        <span className="text-[26px] leading-none font-semibold tracking-tight tabular-nums">{value(metric)}</span>
        <span className="mt-auto pt-1 text-xs">
          <ChangeText change={metric.change} period={period} />
        </span>
      </CardContent>
    </Card>
  )
}

function detail(item: Attention) {
  if (item.key === "orders") return `${shells(item.shells ?? 0)} reserved, oldest ${waited(item.since ?? null)} old`
  if (item.since) return `oldest waiting ${waited(item.since)}`
  if (item.key === "unified") return "approved projects that didn't reach Unified"
  if (item.key === "dms") return "makers who didn't get their review DM in the last 30 days"
  if (item.key === "referrals") return "hints only, nothing happens automatically"
  return ""
}

function AttentionList({ items }: { items: Attention[] }) {
  if (!items.length) {
    return (
      <div className="flex items-center gap-3 px-4 py-6 text-sm text-muted-foreground">
        <CheckCircle2Icon className="size-5 text-ok" aria-hidden="true" />
        Nothing needs attention.
      </div>
    )
  }
  return (
    <ul className="divide-y divide-border">
      {items.map((item) => (
        <li key={item.key}>
          <Link to={item.href} className="group flex items-center gap-3 px-4 py-3 transition-colors hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none">
            <span className={cn("size-2 flex-none rounded-full", item.severity === "urgent" ? "bg-bad" : "bg-warn")} aria-hidden="true" />
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-baseline gap-x-2">
                <span className="font-medium">{item.label}</span>
                {item.severity === "urgent" ? <span className="text-xs font-medium text-bad">urgent</span> : null}
              </span>
              <span className="block truncate text-xs text-muted-foreground">{detail(item)}</span>
            </span>
            <span className="text-xl font-semibold tabular-nums">{count(item.count)}</span>
            <ArrowRightIcon className="size-4 flex-none text-faint transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
          </Link>
        </li>
      ))}
    </ul>
  )
}

function Loading() {
  return (
    <div className="grid gap-6">
      <Skeleton className="h-40 w-full bg-muted" />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-6">
        {Array.from({ length: 6 }, (_, i) => (
          <Skeleton key={i} className="h-24 bg-muted" />
        ))}
      </div>
      <Skeleton className="h-72 w-full bg-muted" />
    </div>
  )
}

export function OverviewPage() {
  const [range, setRange] = useQueryState("range", "7d")
  const current = range === "30d" ? "30d" : "7d"
  const { data, error, reload } = useResource<Dashboard>(`/api/admin/overview?range=${current}`)
  const period = current === "30d" ? "30 days" : "7 days"
  const liability = useLiability()

  return (
    <>
      <PageHeader
        title="Overview"
        description="What needs a person first, then how the last few days went."
        actions={<Segmented label="Period" value={current} options={RANGES} onChange={setRange} />}
      />
      {error && !data ? (
        <Panel>
          <Failure error={error} onRetry={reload} />
        </Panel>
      ) : !data ? (
        <Loading />
      ) : (
        <div className="grid min-w-0 grid-cols-1 gap-6 [&>*]:min-w-0">
          {liability.data ? <LiabilityPanel data={liability.data} /> : null}
          <Section title="Needs attention" description="Urgent first. Each row opens the filtered list." bodyClassName="p-0">
            <AttentionList items={data.attention} />
          </Section>

          <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-6">
            {data.metrics.map((metric) => (
              <MetricTile key={metric.key} metric={metric} period={period} />
            ))}
          </div>

          <div className="grid gap-6 lg:grid-cols-3">
            <Section title="Signups and ships" description={`Per day, last ${data.trend.length} days, UTC.`} className="lg:col-span-2">
              <DayChart data={data.trend} series={TREND} kind="bar" height={240} />
            </Section>
            <Section title="Queues" bodyClassName="p-0">
              <dl className="divide-y divide-border text-sm">
                {(
                  [
                    ["T1 review", data.queues.t1, "/review?tab=t1"],
                    ["T2 review", data.queues.t2, "/review?tab=t2"],
                    ["Waiting on makers", data.queues.changes, "/review?tab=changes"],
                    ["Pending orders", data.queues.orders, "/orders?status=pending"],
                    ...(data.queues.unified ? ([["Unified, waiting", data.queues.unified.pending, "/unified?status=pending"]] as const) : []),
                  ] as const
                ).map(([label, n, to]) => (
                  <div key={label}>
                    <Link to={to} className="flex items-center justify-between px-4 py-2.5 hover:bg-muted/50">
                      <dt className="text-muted-foreground">{label}</dt>
                      <dd className="font-medium tabular-nums">{count(n)}</dd>
                    </Link>
                  </div>
                ))}
              </dl>
            </Section>
          </div>

          <Section
            title="Recent activity"
            actions={
              <Link to="/activity" className="text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
                All activity
              </Link>
            }
            bodyClassName="p-0"
          >
            <ActivityList entries={data.activity} compact />
          </Section>
          <p className="text-xs text-faint">Numbers refresh every 30 seconds, last computed {ago(data.generatedAt)}.</p>
        </div>
      )}
    </>
  )
}

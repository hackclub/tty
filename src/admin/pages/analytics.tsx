import * as React from "react"
import { Skeleton } from "@/admin/components/ui/skeleton"
import { Failure, PageHeader, Panel, Section, Segmented } from "@/admin/components/common"
import { DayChart } from "@/admin/components/lazy-charts"
import { useResource, type Analytics } from "@/admin/lib/api"
import { ago, count, dollars, duration, percent, shells } from "@/admin/lib/format"
import { useQueryState } from "@/admin/lib/router"

const RANGES = [
  ["7d", "7 days"],
  ["30d", "30 days"],
  ["all", "All time"],
] as const

const MODES = [
  ["day", "Per day"],
  ["total", "Running total"],
] as const

const SIGNUP_SERIES = [
  { key: "organic", label: "Organic", color: "var(--chart-1)" },
  { key: "referred", label: "Referred", color: "var(--chart-4)" },
]
const SIGNUP_TOTAL = [{ key: "total", label: "Signups", color: "var(--chart-1)" }]
const PROJECT_SERIES = [
  { key: "building", label: "Building", color: "var(--chart-6)" },
  { key: "t1", label: "In T1", color: "var(--chart-3)" },
  { key: "t2", label: "In T2", color: "var(--chart-4)" },
  { key: "changes", label: "Changes requested", color: "var(--chart-1)" },
  { key: "approved", label: "Approved", color: "var(--chart-2)" },
  { key: "rejected", label: "Rejected", color: "var(--chart-5)" },
]
const SHELL_SERIES = [
  { key: "earned", label: "Hours approved", color: "var(--chart-2)" },
  { key: "spent", label: "Shells spent", color: "var(--chart-3)" },
]
const VALUE_SERIES = [{ key: "dollars", label: "Order value", color: "var(--chart-4)" }]
const REVIEW_SERIES = [
  { key: "t1", label: "T1 decisions", color: "var(--chart-1)" },
  { key: "t2", label: "T2 decisions", color: "var(--chart-2)" },
]

const DECISION_LABEL: Record<string, string> = { approved: "approved", changes: "changes", rejected: "rejected", returned: "sent back", reverted: "reverted" }

function running<T extends { day: string }>(days: T[], key: keyof T, start: number) {
  let total = start
  return days.map((d) => {
    total += Number(d[key])
    return Math.round(total * 100) / 100
  })
}

function Funnel({ steps }: { steps: Analytics["funnel"] }) {
  const first = steps[0]?.n ?? 0
  return (
    <ol className="grid gap-3">
      {steps.map((step, i) => {
        const share = first ? step.n / first : 0
        const prev = i ? steps[i - 1]!.n : null
        return (
          <li key={step.key}>
            <div className="mb-1 flex items-baseline justify-between gap-3 text-sm">
              <span>{step.label}</span>
              <span className="tabular-nums">
                <span className="font-medium">{count(step.n)}</span>
                <span className="ml-2 text-xs text-faint">{percent(share)}</span>
              </span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-muted">
              <div className="h-full rounded-full bg-chart-1" style={{ width: `${Math.max(share * 100, step.n ? 1 : 0)}%` }} />
            </div>
            {prev !== null && prev > 0 && prev > step.n ? <p className="mt-0.5 text-[11px] text-faint">-{percent((prev - step.n) / prev)} from the step above</p> : null}
          </li>
        )
      })}
    </ol>
  )
}

function Bars({ rows }: { rows: { key: string; label: React.ReactNode; value: number; text: string; sub?: string }[] }) {
  const max = Math.max(...rows.map((r) => r.value), 1)
  return (
    <ul className="grid gap-2.5">
      {rows.map((r) => (
        <li key={r.key} className="grid gap-1">
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <span className="min-w-0 truncate">{r.label}</span>
            <span className="flex-none tabular-nums">
              <span className="font-medium">{r.text}</span>
              {r.sub ? <span className="ml-2 text-xs text-faint">{r.sub}</span> : null}
            </span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-muted">
            <div className="h-full rounded-full bg-chart-4" style={{ width: `${(r.value / max) * 100}%` }} />
          </div>
        </li>
      ))}
    </ul>
  )
}

function Figure({ label, value, hint }: { label: string; value: React.ReactNode; hint?: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-0.5 text-xl font-semibold tracking-tight tabular-nums">{value}</p>
      {hint ? <p className="text-xs text-faint">{hint}</p> : null}
    </div>
  )
}

function Loading() {
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      {Array.from({ length: 6 }, (_, i) => (
        <Skeleton key={i} className="h-80 bg-muted" />
      ))}
    </div>
  )
}

export function AnalyticsPage() {
  const [range, setRange] = useQueryState("range", "30d")
  const current = (RANGES.some(([key]) => key === range) ? range : "30d") as "7d" | "30d" | "all"
  const [signupMode, setSignupMode] = React.useState<"day" | "total">("day")
  const [shellMode, setShellMode] = React.useState<"day" | "total">("total")
  const { data, error, reload } = useResource<Analytics>(`/api/admin/analytics?range=${current}`)

  const signupData = React.useMemo(() => {
    if (!data) return []
    if (signupMode === "day") return data.signups.days
    const totals = running(data.signups.days, "signups", data.signups.before)
    return data.signups.days.map((d, i) => ({ day: d.day, total: totals[i]! }))
  }, [data, signupMode])

  const shellData = React.useMemo(() => {
    if (!data) return []
    if (shellMode === "day") return data.shells.days.map((d) => ({ day: d.day, earned: d.earned, spent: d.spent }))
    const earned = running(data.shells.days, "earned", data.shells.earnedBefore)
    const spent = running(data.shells.days, "spent", data.shells.spentBefore)
    return data.shells.days.map((d, i) => ({ day: d.day, earned: earned[i]!, spent: spent[i]! }))
  }, [data, shellMode])

  const totals = React.useMemo(() => {
    if (!data) return null
    const signups = data.signups.days.reduce((s, d) => s + d.signups, 0)
    const cents = data.shells.days.reduce((s, d) => s + d.cents, 0)
    const orders = data.shells.days.reduce((s, d) => s + d.orders, 0)
    const earned = data.shells.days.reduce((s, d) => s + d.earned, 0)
    const spent = data.shells.days.reduce((s, d) => s + d.spent, 0)
    const decisions = data.reviews.days.reduce((s, d) => s + d.t1 + d.t2, 0)
    const created = data.projects.reduce((s, d) => s + d.building + d.t1 + d.t2 + d.changes + d.approved + d.rejected, 0)
    return { signups, cents, orders, earned, spent, decisions, created }
  }, [data])

  return (
    <>
      <PageHeader
        title="Analytics"
        description="Days are UTC. Every chart covers the selected period."
        actions={<Segmented label="Period" value={current} options={RANGES} onChange={setRange} />}
      />
      {error && !data ? (
        <Panel>
          <Failure error={error} onRetry={reload} />
        </Panel>
      ) : !data || !totals ? (
        <Loading />
      ) : (
        <div className="grid gap-6">
          <div className="grid gap-6 lg:grid-cols-3">
            <Section
              title="Signups"
              description={`${count(totals.signups)} in this period, ${percent(totals.signups ? data.referralShare.referred / totals.signups : null)} through a referral link.`}
              actions={<Segmented label="Signups view" value={signupMode} options={MODES} onChange={setSignupMode} />}
              className="lg:col-span-2"
            >
              {signupMode === "day" ? (
                <DayChart data={signupData} series={SIGNUP_SERIES} kind="stacked" height={260} />
              ) : (
                <DayChart data={signupData} series={SIGNUP_TOTAL} kind="area" height={260} />
              )}
            </Section>
            <Section title="Funnel" description="People who signed up in this period, and how far they got.">
              <Funnel steps={data.funnel} />
            </Section>
          </div>

          <Section title="Projects created" description={`${count(totals.created)} created per day, coloured by where each one is now.`}>
            <DayChart data={data.projects} series={PROJECT_SERIES} kind="stacked" height={260} />
          </Section>

          <div className="grid gap-6 lg:grid-cols-2">
            <Section
              title="Hours approved and shells spent"
              description={`1 approved hour is 1 shell. ${hours2(totals.earned)} approved and ${shells(totals.spent)} spent in this period.`}
              actions={<Segmented label="Shells view" value={shellMode} options={MODES} onChange={setShellMode} />}
            >
              <DayChart data={shellData} series={SHELL_SERIES} kind={shellMode === "day" ? "bar" : "line"} height={240} decimals />
            </Section>
            <Section title="Order value" description={`What the prizes cost to fulfil: ${dollars(totals.cents)} over ${count(totals.orders)} orders.`}>
              <DayChart
                data={data.shells.days.map((d) => ({ day: d.day, dollars: d.cents / 100 }))}
                series={VALUE_SERIES}
                kind="bar"
                height={240}
                format={(v) => dollars(Math.round(v * 100))}
                axisFormat={(v) => `$${v}`}
              />
            </Section>
          </div>

          <div className="grid gap-6 lg:grid-cols-3">
            <Section title="Top prizes" description="Pending and fulfilled orders in this period, by fulfilment cost." className="lg:col-span-2">
              {data.prizes.length ? (
                <Bars
                  rows={data.prizes.map((p) => ({
                    key: p.prize,
                    label: p.name,
                    value: p.cents,
                    text: dollars(p.cents),
                    sub: `${count(p.orders)} ${p.orders === 1 ? "order" : "orders"}, ${shells(p.shells)}`,
                  }))}
                />
              ) : (
                <p className="text-sm text-muted-foreground">No orders in this period.</p>
              )}
            </Section>
            <Section title="Rate used" description={`Base rate is $${data.baseRate} per shell. A higher promo rate makes prizes cheaper in shells.`}>
              {data.rates.length ? (
                <ul className="grid gap-3">
                  {data.rates.map((r) => (
                    <li key={r.rate} className="flex items-baseline justify-between gap-3 text-sm">
                      <span>
                        ${r.rate} per shell <span className="text-xs text-faint">{r.kind === "other" ? "earlier rate" : r.kind}</span>
                      </span>
                      <span className="text-right tabular-nums">
                        <span className="font-medium">{count(r.orders)} orders</span>
                        <span className="block text-xs text-faint">
                          {dollars(r.cents)}, {shells(r.shells)}
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">No orders in this period.</p>
              )}
            </Section>
          </div>

          <Section title="Review throughput" description={`${count(totals.decisions)} decisions in this period. Waits run from when a project entered the queue to its decision.`}>
            <div className="mb-5 grid grid-cols-2 gap-4 sm:grid-cols-4">
              <Figure label="Median wait in T1" value={duration(data.reviews.medians.t1.seconds)} hint={`${count(data.reviews.medians.t1.reviews)} decisions`} />
              <Figure label="Median wait in T2" value={duration(data.reviews.medians.t2.seconds)} hint={`${count(data.reviews.medians.t2.reviews)} decisions`} />
              {(["t1", "t2"] as const).map((stage) => {
                const rows = data.reviews.decisions.filter((d) => d.stage === stage)
                return (
                  <div key={stage} className="min-w-0">
                    <p className="text-xs text-muted-foreground">{stage.toUpperCase()} outcomes</p>
                    {rows.length ? (
                      <p className="mt-1 text-sm text-pretty">
                        {rows.map((d, i) => (
                          <span key={d.decision}>
                            {i ? ", " : ""}
                            <span className="font-medium tabular-nums">{count(d.n)}</span> {DECISION_LABEL[d.decision] ?? d.decision}
                          </span>
                        ))}
                      </p>
                    ) : (
                      <p className="mt-1 text-sm text-faint">none</p>
                    )}
                  </div>
                )
              })}
            </div>
            <DayChart data={data.reviews.days} series={REVIEW_SERIES} kind="stacked" height={220} />
          </Section>
          <p className="text-xs text-faint">
            {data.start} to {data.end}. Recomputed at most every 30 seconds, last {ago(data.generatedAt)}. Hours approved are counted on the day of the final T2 approval.
          </p>
        </div>
      )}
    </>
  )
}

function hours2(value: number) {
  return `${Math.round(value * 100) / 100}h`
}

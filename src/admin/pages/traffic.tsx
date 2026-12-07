import * as React from "react"
import { Skeleton } from "@/admin/components/ui/skeleton"
import { Input } from "@/admin/components/ui/input"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/admin/components/ui/table"
import { Failure, PageHeader, Panel, Section, Segmented, Stat } from "@/admin/components/common"
import { DayChart } from "@/admin/components/lazy-charts"
import { useResource } from "@/admin/lib/api"
import { ago, count, dollars, duration, percent, shells } from "@/admin/lib/format"
import { useQueryState } from "@/admin/lib/router"

type Row = { key: string; views: number; visitors: number }
type Step = { key: string; label: string; n: number; ofFirst: number | null; ofPrevious: number | null; dropped: number }
type Totals = { visits: number; views: number; signups: number; orders: number; cents: number; loginsStarted: number; linksCopied: number }
type Liability = {
  issued: number
  approvedHours: number
  bonus: number
  clawedBack: number
  spent: number
  outstanding: number
  reserved: number
  rate: number
  baseRate: number
  promoRate: number | null
  liabilityCents: number
  liabilityAtCurrentCents: number
  worstCaseCents: number
  spentCents: number
  pendingOrderCents: number
  pendingOrders: number
}
type Report = {
  period: { range: string; start: string; end: string; days: number; prev: { start: string; end: string } }
  generatedAt: string
  totals: { current: Totals; previous: Totals }
  days: { day: string; views: number; visitors: number }[]
  authShare: { in: number; out: number }
  refPresent: number
  pages: Row[]
  referrers: Row[]
  utm: { source: string; medium: string; campaign: string; views: number; visitors: number }[]
  devices: Row[]
  countries: Row[]
  visitorRegions: { region: string; label: string; views: number; visitors: number }[]
  funnel: Step[]
  funnelPrevious: Step[]
  events: { name: string; views: number; visitors: number; previous: number }[]
  commands: Row[]
  guides: Row[]
  galleryViews: number
  galleryPrevious: number
  guideViews: number
  guidePrevious: number
  shop: {
    prizes: { prize: string; name: string; orders: number; quantity: number; shells: number; cents: number }[]
    regions: { region: string; label: string; orders: number; makers: number; shells: number; cents: number }[]
    makersOrdering: number
    regionChanges: { region: string; label: string; views: number; visitors: number }[]
    limitHits: number
    limitHitsPrevious: number
    rates: { rate: number; kind: string; orders: number; shells: number; cents: number }[]
  }
  referrals: { linksCopied: number; linksCopiedPrevious: number; signups: number; referrers: number; active: number }
  review: {
    queue: { day: string; t1: number; t2: number }[]
    stages: { stage: string; decisions: number; medianSeconds: number; p90Seconds: number }[]
    reviewers: { id: string; name: string; decisions: number; approved: number; sentBack: number; t1: number; t2: number }[]
  }
  shells: Liability & { days: { day: string; issued: number; spent: number; cents: number; orders: number }[] }
}

const RANGES = [
  ["24h", "Today"],
  ["7d", "7 days"],
  ["30d", "30 days"],
  ["all", "All time"],
  ["custom", "Custom"],
] as const

const VISIT_SERIES = [
  { key: "visitors", label: "Visitors", color: "var(--chart-1)" },
  { key: "views", label: "Page views", color: "var(--chart-4)" },
]
const QUEUE_SERIES = [
  { key: "t1", label: "T1 queue", color: "var(--chart-1)" },
  { key: "t2", label: "T2 queue", color: "var(--chart-4)" },
]
const SHELL_SERIES = [
  { key: "issued", label: "Shells issued", color: "var(--chart-2)" },
  { key: "spent", label: "Shells spent", color: "var(--chart-3)" },
]

function delta(current: number, previous: number) {
  if (!previous) return current ? "new, none in the period before" : "no change"
  const pct = Math.round(((current - previous) / previous) * 100)
  if (pct === 0) return "flat on the period before"
  return `${pct > 0 ? "+" : ""}${pct}% on the period before`
}

function csvHref(table: string, query: string) {
  return `/api/admin/traffic.csv?table=${table}&${query}`
}

function CsvLink({ table, query }: { table: string; query: string }) {
  return (
    <a href={csvHref(table, query)} download className="text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
      CSV
    </a>
  )
}

function Grid({ head, rows, empty = "Nothing recorded in this period." }: { head: string[]; rows: React.ReactNode[][]; empty?: string }) {
  if (!rows.length) return <p className="text-sm text-muted-foreground">{empty}</p>
  return (
    <div className="overflow-x-auto">
      <Table>
        <TableHeader>
          <TableRow>
            {head.map((h, i) => (
              <TableHead key={h} className={i ? "text-right" : undefined}>
                {h}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row, i) => (
            <TableRow key={i}>
              {row.map((cell, j) => (
                <TableCell key={j} className={j ? "text-right tabular-nums" : "max-w-[18rem] truncate"}>
                  {cell}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}

function Funnel({ steps, previous }: { steps: Step[]; previous: Step[] }) {
  return (
    <ol className="grid gap-3">
      {steps.map((step, i) => {
        const was = previous[i]
        return (
          <li key={step.key}>
            <div className="mb-1 flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
              <span>{step.label}</span>
              <span className="tabular-nums">
                <span className="font-medium">{count(step.n)}</span>
                <span className="ml-2 text-xs text-faint">{percent(step.ofFirst)} of first</span>
                {i ? <span className="ml-2 text-xs text-faint">{percent(step.ofPrevious)} of previous</span> : null}
              </span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-muted">
              <div className="h-full rounded-full bg-chart-1" style={{ width: `${Math.max((step.ofFirst ?? 0) * 100, step.n ? 1 : 0)}%` }} />
            </div>
            <p className="mt-0.5 text-[11px] text-faint">
              {i && step.dropped ? `${count(step.dropped)} dropped here. ` : ""}
              {was ? `Period before: ${count(was.n)}.` : ""}
            </p>
          </li>
        )
      })}
    </ol>
  )
}

export function LiabilityPanel({ data, title = "Shell liability" }: { data: Liability; title?: string }) {
  return (
    <Section
      title={title}
      description={`Shells makers have earned and not spent, valued at the base rate of $${data.baseRate} per shell. This is what the shop owes if every one is spent.`}
    >
      <div className="grid grid-cols-2 gap-x-6 lg:grid-cols-4 [&>*]:min-w-0">
        <Stat label="Outstanding liability" value={dollars(data.liabilityCents)} hint={`${shells(data.outstanding)} unspent`} />
        <Stat
          label="Worst case"
          value={dollars(data.worstCaseCents)}
          hint={data.promoRate && data.promoRate > data.baseRate ? `at the $${data.promoRate} promo rate` : "no promo above the base rate"}
        />
        <Stat label="Issued" value={shells(data.issued)} hint={`${shells(data.approvedHours)} approved, ${shells(data.bonus)} bonus`} />
        <Stat label="Spent" value={shells(data.spent)} hint={`${dollars(data.spentCents)} at base, ${count(data.pendingOrders)} pending worth ${dollars(data.pendingOrderCents)}`} />
      </div>
    </Section>
  )
}

export function useLiability() {
  return useResource<Liability>("/api/admin/liability")
}

function Loading() {
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      {Array.from({ length: 6 }, (_, i) => (
        <Skeleton key={i} className="h-72 bg-muted" />
      ))}
    </div>
  )
}

export function TrafficPage() {
  const [range, setRange] = useQueryState("range", "7d")
  const [from, setFrom] = useQueryState("from", "")
  const [to, setTo] = useQueryState("to", "")
  const current = RANGES.some(([key]) => key === range) ? range : "7d"
  const query = `range=${current}${current === "custom" ? `&from=${from}&to=${to}` : ""}`
  const ready = current !== "custom" || (/^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to))
  const { data, error, reload } = useResource<Report>(ready ? `/api/admin/traffic?${query}` : null)

  const pick = (label: string, value: string, set: (v: string) => void) => (
    <label className="flex items-center gap-2 text-[13px] text-muted-foreground">
      {label}
      <Input type="date" value={value} onChange={(e) => set(e.target.value)} className="h-8 w-40" />
    </label>
  )

  return (
    <>
      <PageHeader
        title="Traffic"
        description="First-party, cookieless page and event counts, plus the funnel, shop, referral, review and shell numbers behind them. Days are UTC. Visitors are unique per day."
        actions={
          <>
            <Segmented label="Period" value={current as (typeof RANGES)[number][0]} options={RANGES} onChange={setRange} />
            {current === "custom" ? (
              <>
                {pick("From", from, setFrom)}
                {pick("To", to, setTo)}
              </>
            ) : null}
          </>
        }
      />
      {!ready ? (
        <Panel>
          <p className="py-6 text-sm text-muted-foreground">Pick a start and end date.</p>
        </Panel>
      ) : error && !data ? (
        <Panel>
          <Failure error={error} onRetry={reload} />
        </Panel>
      ) : !data ? (
        <Loading />
      ) : (
        <Body data={data} query={query} />
      )}
    </>
  )
}

function Body({ data, query }: { data: Report; query: string }) {
  const { current: now, previous: before } = data.totals
  const csv = (table: string) => <CsvLink table={table} query={query} />
  const views = (rows: Row[], unit = "") => rows.map((r) => [`${r.key}${unit}`, count(r.views), count(r.visitors)])
  const loggedIn = data.authShare.in + data.authShare.out
  const devices = data.devices.reduce((s, d) => s + d.views, 0)

  return (
    <div className="grid min-w-0 gap-8 [&>*]:min-w-0">
      <LiabilityPanel data={data.shells} />

      <Section title="Traffic" description={`${data.period.start} to ${data.period.end}, compared with ${data.period.prev.start} to ${data.period.prev.end}.`} actions={csv("visitors_daily")}>
        <div className="mb-5 grid grid-cols-2 gap-x-6 lg:grid-cols-5 [&>*]:min-w-0">
          <Stat label="Visitors" value={count(now.visits)} hint={delta(now.visits, before.visits)} />
          <Stat label="Page views" value={count(now.views)} hint={delta(now.views, before.views)} />
          <Stat label="Signups" value={count(now.signups)} hint={delta(now.signups, before.signups)} />
          <Stat label="Orders" value={count(now.orders)} hint={delta(now.orders, before.orders)} />
          <Stat label="Order value" value={dollars(now.cents)} hint={delta(now.cents, before.cents)} />
        </div>
        <DayChart data={data.days} series={VISIT_SERIES} kind="area" height={260} />
        <p className="mt-3 text-xs text-faint">
          {percent(loggedIn ? data.authShare.in / loggedIn : null)} of page views were logged in. {count(data.refPresent)} came with a referral link.
          {devices ? ` ${percent(data.devices.find((d) => d.key === "mobile")?.views ? (data.devices.find((d) => d.key === "mobile")!.views / devices) : 0)} on mobile.` : ""}
        </p>
      </Section>

      <div className="grid gap-8 lg:grid-cols-2 [&>*]:min-w-0">
        <Section title="Top pages" actions={csv("pages")}>
          <Grid head={["Path", "Views", "Visitors"]} rows={views(data.pages)} />
        </Section>
        <Section title="Top referrers" description="Host only, never the full address." actions={csv("referrers")}>
          <Grid head={["Host", "Views", "Visitors"]} rows={views(data.referrers)} empty="No outside referrers in this period." />
        </Section>
        <Section title="UTM campaigns" actions={csv("utm")}>
          <Grid head={["Source / medium / campaign", "Views", "Visitors"]} rows={data.utm.map((r) => [[r.source, r.medium, r.campaign].filter(Boolean).join(" / ") || "none", count(r.views), count(r.visitors)])} empty="No tagged links in this period." />
        </Section>
        <Section title="Devices" actions={csv("devices")}>
          <Grid head={["Class", "Views", "Visitors"]} rows={views(data.devices)} />
        </Section>
        <Section title="Countries" description="Only when the host passes a country header." actions={csv("countries")}>
          <Grid head={["Country", "Views", "Visitors"]} rows={views(data.countries)} empty="No country information in this period." />
        </Section>
        <Section title="Visitor regions" description="Countries grouped into the shop's regions.">
          <Grid head={["Region", "Views", "Visitors"]} rows={data.visitorRegions.map((r) => [r.label, count(r.views), count(r.visitors)])} empty="No country information in this period." />
        </Section>
      </div>

      <Section title="Funnel" description="Traffic steps count unique visitors per day. The rest follow the people who signed up in this period." actions={csv("funnel")}>
        <Funnel steps={data.funnel} previous={data.funnelPrevious} />
      </Section>

      <div className="grid gap-8 lg:grid-cols-2 [&>*]:min-w-0">
        <Section title="Events" description="Named events only. Terminal commands carry the command name, never arguments." actions={csv("events")}>
          <Grid head={["Event", "Count", "Visitors", "Before"]} rows={data.events.map((e) => [e.name, count(e.views), count(e.visitors), count(e.previous)])} />
        </Section>
        <Section title="Terminal commands" actions={csv("commands")}>
          <Grid head={["Command", "Runs", "Visitors"]} rows={views(data.commands)} />
        </Section>
        <Section title="Guides" description={`${count(data.guideViews)} guide views, ${delta(data.guideViews, data.guidePrevious)}.`} actions={csv("guides")}>
          <Grid head={["Guide", "Views", "Visitors"]} rows={views(data.guides)} />
        </Section>
        <Section title="Gallery and shop region picks" description={`${count(data.galleryViews)} gallery views, ${delta(data.galleryViews, data.galleryPrevious)}. Regions visitors switched the public shop to:`}>
          <Grid head={["Region picked", "Changes", "Visitors"]} rows={data.shop.regionChanges.map((r) => [r.label, count(r.views), count(r.visitors)])} empty="Nobody changed region." />
        </Section>
      </div>

      <div className="grid gap-8 lg:grid-cols-2 [&>*]:min-w-0">
        <Section title="Demand by prize" description={`${count(data.shop.makersOrdering)} makers ordered. Pending and fulfilled orders.`} actions={csv("shop_prizes")}>
          <Grid head={["Prize", "Orders", "Shells", "Value"]} rows={data.shop.prizes.map((p) => [p.name, count(p.orders), shells(p.shells), dollars(p.cents)])} empty="No orders in this period." />
        </Section>
        <Section title="Demand by region" description={`${count(data.shop.limitHits)} per-person limit hits, ${delta(data.shop.limitHits, data.shop.limitHitsPrevious)}.`} actions={csv("shop_regions")}>
          <Grid head={["Region", "Orders", "Makers", "Shells", "Value"]} rows={data.shop.regions.map((r) => [r.label, count(r.orders), count(r.makers), shells(r.shells), dollars(r.cents)])} empty="No orders in this period." />
        </Section>
        <Section title="Promo and base revenue" description="Orders by the shell rate they were placed at." actions={csv("shop_rates")}>
          <Grid head={["Rate", "Orders", "Shells", "Value"]} rows={data.shop.rates.map((r) => [`$${r.rate} per shell, ${r.kind === "other" ? "earlier rate" : r.kind}`, count(r.orders), shells(r.shells), dollars(r.cents)])} empty="No orders in this period." />
        </Section>
        <Section title="Referrals" description="Links copied, who signed up through one, and who went on to earn." actions={csv("referrals")}>
          <div className="grid grid-cols-2 gap-x-6 sm:grid-cols-4 [&>*]:min-w-0">
            <Stat label="Links copied" value={count(data.referrals.linksCopied)} hint={delta(data.referrals.linksCopied, data.referrals.linksCopiedPrevious)} />
            <Stat label="Signups" value={count(data.referrals.signups)} hint={`${count(data.referrals.referrers)} referrers`} />
            <Stat label="Active" value={count(data.referrals.active)} hint="earned the active hours" />
            <Stat label="Activation" value={percent(data.referrals.signups ? data.referrals.active / data.referrals.signups : null)} hint="of referred signups" />
          </div>
        </Section>
      </div>

      <Section title="Review queue" description="Projects waiting at the end of each day. Reconstructed from review history." actions={csv("queue_daily")}>
        <DayChart data={data.review.queue} series={QUEUE_SERIES} kind="stacked" height={220} />
        <div className="mt-5 grid gap-8 lg:grid-cols-2 [&>*]:min-w-0">
          <div>
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-sm font-medium">Time in stage</h3>
              {csv("review_stages")}
            </div>
            <Grid head={["Stage", "Decisions", "Median", "p90"]} rows={data.review.stages.map((s) => [s.stage.toUpperCase(), count(s.decisions), duration(s.medianSeconds), duration(s.p90Seconds)])} empty="No decisions in this period." />
          </div>
          <div>
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-sm font-medium">Decisions per reviewer</h3>
              {csv("reviewers")}
            </div>
            <Grid head={["Reviewer", "Decisions", "Approved", "Sent back", "T1 / T2"]} rows={data.review.reviewers.map((r) => [r.name, count(r.decisions), count(r.approved), count(r.sentBack), `${r.t1} / ${r.t2}`])} empty="No decisions in this period." />
          </div>
        </div>
      </Section>

      <Section title="Shells issued and spent" description="Issued is approved hours plus bonuses on the day they happened." actions={csv("shells_daily")}>
        <DayChart data={data.shells.days} series={SHELL_SERIES} kind="bar" height={240} decimals />
      </Section>

      <p className="text-xs text-faint">Recomputed at most every 30 seconds, last {ago(data.generatedAt)}. Traffic is aggregated from raw rows every 10 minutes; raw rows are deleted after 30 days.</p>
    </div>
  )
}

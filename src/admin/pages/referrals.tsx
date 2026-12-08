import * as React from "react"
import { cn } from "cn"
import { DownloadIcon, FlagIcon, TrophyIcon } from "lucide-react"
import { Button } from "@/admin/components/ui/button"
import { Badge } from "@/admin/components/ui/badge"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/admin/components/ui/sheet"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/admin/components/ui/table"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/admin/components/ui/tooltip"
import { Empty, Failure, FurthestBadge, Mono, PageHeader, Pager, Panel, RowsSkeleton, SearchBox, Section, Segmented, Stat } from "@/admin/components/common"
import { DayChart } from "@/admin/components/lazy-charts"
import { query, useResource, type ReferralFlag, type ReferralOverview, type ReferrerDetail } from "@/admin/lib/api"
import { ago, count, date, displayName, hours, percent, shells } from "@/admin/lib/format"
import { Link, useLocation, useQueryState } from "@/admin/lib/router"

const SHOW = [
  ["all", "All referrers"],
  ["flagged", "Odd patterns"],
] as const

const DAILY = [{ key: "referred", label: "Referred signups", color: "var(--chart-4)" }]

function Flags({ flags }: { flags: ReferralFlag[] }) {
  if (!flags.length) return null
  return (
    <span className="flex flex-wrap gap-1">
      {flags.map((f) => (
        <Tooltip key={f.code}>
          <TooltipTrigger asChild>
            <Badge variant="outline" className="h-5 cursor-default gap-1 rounded-full border-warn/40 bg-warn/10 px-2 text-[11px] font-medium text-warn">
              <FlagIcon className="size-3" aria-hidden="true" />
              {f.title}
            </Badge>
          </TooltipTrigger>
          <TooltipContent className="max-w-xs">{f.detail}</TooltipContent>
        </Tooltip>
      ))}
    </span>
  )
}

function Drilldown({ slackId, onClose }: { slackId: string; onClose: () => void }) {
  const { data, error, reload } = useResource<ReferrerDetail>(`/api/admin/referrals?referrer=${encodeURIComponent(slackId)}`)
  const active = data?.referred.filter((r) => r.active).length ?? 0
  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="w-full gap-0 overflow-y-auto p-0 sm:max-w-lg">
        <SheetHeader className="border-b border-border p-4">
          <SheetTitle>{data ? displayName(data.referrer) : "Referrals"}</SheetTitle>
          <SheetDescription>
            {data ? (
              <>
                {count(data.referred.length)} referred, {count(active)} active (at least {data.activeHours}h approved).{" "}
                <Link to={`/users/${encodeURIComponent(slackId)}`} className="underline underline-offset-4">
                  Open profile
                </Link>
              </>
            ) : (
              "Loading"
            )}
          </SheetDescription>
        </SheetHeader>
        {error && !data ? (
          <Failure error={error} onRetry={reload} />
        ) : !data ? (
          <RowsSkeleton rows={5} columns={3} />
        ) : (
          <ul className="divide-y divide-border">
            {data.referred.map((r) => (
              <li key={r.slackId} className="flex items-start gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <Link to={`/users/${encodeURIComponent(r.slackId)}`} className="block truncate font-medium underline-offset-4 hover:underline">
                    {displayName(r)}
                  </Link>
                  <p className="text-xs text-faint">
                    joined {date(r.joinedAt ?? r.referredAt)}, {r.projects} {r.projects === 1 ? "project" : "projects"}
                  </p>
                  <FurthestBadge furthest={r.furthest} />
                </div>
                <div className="flex flex-none flex-col items-end gap-1">
                  <Badge variant="outline" className={cn("h-5 rounded-full px-2 text-[11px]", r.active ? "border-ok/40 bg-ok/10 text-ok" : "border-border text-muted-foreground")}>
                    {r.active ? "Active" : "Passive"}
                  </Badge>
                  <span className="text-sm tabular-nums">{hours(r.approvedHours)}</span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </SheetContent>
    </Sheet>
  )
}

export function ReferralsPage() {
  const [show, setShow] = useQueryState("flagged")
  const [q, setQ] = useQueryState("q")
  const [offset, setOffset] = useQueryState("offset", "0")
  const { search } = useLocation()
  const [referrer, setReferrer] = React.useState(() => search.get("referrer") ?? "")
  const flagged = show === "1"
  const { data, error, loading, reload } = useResource<ReferralOverview>(query("/api/admin/referrals", { flagged: flagged ? "1" : "", q, offset: Number(offset) || 0 }))

  return (
    <>
      <PageHeader
        title="Referrals"
        description={`A referral is active once the person who signed up has at least ${data?.activeHours ?? 2} approved hours, otherwise it's passive. Ranked by active referrals, then total.`}
        actions={
          <Button variant="outline" size="sm" asChild>
            <a href="/api/admin/referrals.csv" download>
              <DownloadIcon data-icon="inline-start" />
              Export CSV
            </a>
          </Button>
        }
      />
      {data ? (
        <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-5">
          <Stat label="Links created" value={count(data.totals.codes)} hint={`${count(data.totals.referrers)} have referred someone`} />
          <Stat label="Referred signups" value={count(data.totals.referrals)} hint={`${percent(data.totals.share)} of all signups`} />
          <Stat label="Active" value={count(data.totals.active)} hint={`${count(data.totals.passive)} passive`} />
          <Stat label="Conversion" value={percent(data.totals.conversion)} hint="passive to active" />
          <Stat label="Rewards paid" value={shells(data.totals.earnedPassive + data.totals.earnedActive)} hint={`${shells(data.totals.earnedPassive)} passive, ${shells(data.totals.earnedActive)} active`} />
        </div>
      ) : null}
      {data ? (
        <Section title="Referred signups per day" description="UTC days, up to the last 180." className="mb-6">
          <DayChart data={data.daily} series={DAILY} kind="bar" height={200} />
        </Section>
      ) : null}
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <SearchBox value={q} onChange={setQ} placeholder="Search referrer, Slack ID or code" />
        <div className="flex items-center gap-3">
          <Segmented label="Show" value={flagged ? "flagged" : "all"} options={SHOW} onChange={(v) => setShow(v === "flagged" ? "1" : "")} />
          {data && data.flaggedCount ? <span className="text-xs text-warn tabular-nums">{count(data.flaggedCount)} flagged</span> : null}
        </div>
      </div>
      <Panel>
        {error && !data ? (
          <Failure error={error} onRetry={reload} />
        ) : !data ? (
          <RowsSkeleton columns={6} />
        ) : !data.leaders.length ? (
          <Empty title={flagged ? "No odd patterns" : q ? "No matching referrers" : "No referrals yet"} icon={TrophyIcon}>
            {flagged ? "Nothing here looks unusual right now." : "Referrers show up here once someone signs up through their link."}
          </Empty>
        ) : (
          <>
            <Table className={cn(loading && "opacity-60")}>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="w-12">#</TableHead>
                  <TableHead>Referrer</TableHead>
                  <TableHead className="text-right">Active</TableHead>
                  <TableHead className="text-right">Passive</TableHead>
                  <TableHead className="hidden text-right md:table-cell">Total</TableHead>
                  <TableHead className="hidden text-right lg:table-cell">Shells earned</TableHead>
                  <TableHead className="hidden text-right lg:table-cell">Their hours</TableHead>
                  <TableHead className="hidden md:table-cell">Latest</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.leaders.map((r) => (
                  <TableRow key={r.slackId} className="cursor-pointer" onClick={() => setReferrer(r.slackId)}>
                    <TableCell className="text-muted-foreground tabular-nums">{r.rank}</TableCell>
                    <TableCell className="max-w-[20rem]">
                      <button type="button" className="block max-w-full truncate text-left font-medium underline-offset-4 hover:underline" onClick={() => setReferrer(r.slackId)}>
                        {displayName(r)}
                      </button>
                      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        {r.code ? <Mono className="text-[11.5px] text-faint">{r.code}</Mono> : null}
                        <Flags flags={r.flags} />
                      </span>
                    </TableCell>
                    <TableCell className="text-right font-medium tabular-nums">{r.active}</TableCell>
                    <TableCell className="text-right text-muted-foreground tabular-nums">{r.passive}</TableCell>
                    <TableCell className="hidden text-right tabular-nums md:table-cell">{r.referrals}</TableCell>
                    <TableCell className="hidden text-right tabular-nums lg:table-cell">
                      {shells(r.earnedPassive + r.earnedActive)}
                      <span className="block text-xs text-muted-foreground">{r.earnedPassive} passive, {r.earnedActive} active</span>
                    </TableCell>
                    <TableCell className="hidden text-right tabular-nums lg:table-cell">{hours(r.hours)}</TableCell>
                    <TableCell className="hidden text-muted-foreground md:table-cell">{ago(r.latest)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <Pager offset={Number(offset) || 0} total={data.total} pageSize={data.pageSize} onChange={(n) => setOffset(String(n))} />
          </>
        )}
      </Panel>
      <p className="mt-3 text-xs text-faint">Flags are hints for a reviewer. Nothing happens to an account automatically.</p>
      {referrer ? <Drilldown slackId={referrer} onClose={() => setReferrer("")} /> : null}
    </>
  )
}

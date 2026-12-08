import * as React from "react"
import { cn } from "cn"
import { ArrowDownIcon, ArrowUpIcon, DownloadIcon, UsersIcon } from "lucide-react"
import { Button } from "@/admin/components/ui/button"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/admin/components/ui/select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/admin/components/ui/table"
import { Empty, Failure, FurthestBadge, Mono, PageHeader, Pager, Panel, RowsSkeleton, SearchBox, Yes } from "@/admin/components/common"
import { query, useResource, type Paged, type Signup } from "@/admin/lib/api"
import { SlackAvatar } from "@/admin/components/slack-avatar"
import { ago, count, dateTime, displayName, hours } from "@/admin/lib/format"
import { Link, useLocation, useQueryState } from "@/admin/lib/router"

const FILTERS = [
  { key: "source", label: "Source", options: [["referred", "Referred"], ["organic", "Organic"]] },
  { key: "project", label: "Projects", options: [["yes", "Has a project"], ["no", "No project"]] },
  { key: "approved", label: "Approved", options: [["yes", "Has approved hours"], ["no", "No approved hours"]] },
  { key: "hackatime", label: "Hackatime", options: [["yes", "Connected"], ["no", "Not connected"]] },
  { key: "identity", label: "Identity", options: [["yes", "Complete"], ["no", "Missing or incomplete"]] },
] as const

type SortKey = "joined" | "name" | "projects" | "approved" | "furthest"

const IDENTITY_TEXT: Record<Signup["identity"], [string, string]> = {
  complete: ["Complete", "text-foreground"],
  incomplete: ["Incomplete", "text-warn"],
  missing: ["Missing", "text-faint"],
}

function Filter({ name, label, options }: { name: string; label: string; options: readonly (readonly [string, string])[] }) {
  const [value, setValue] = useQueryState(name)
  return (
    <Select value={value || "any"} onValueChange={(next) => setValue(next === "any" ? "" : next)}>
      <SelectTrigger className={cn("w-full sm:w-auto", value && "border-ring text-foreground")} aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="any">{label}: any</SelectItem>
        {options.map(([key, text]) => (
          <SelectItem key={key} value={key}>
            {text}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

function SortHead({ name, label, sort, dir, onSort, className }: { name: SortKey; label: string; sort: string; dir: string; onSort: (name: SortKey) => void; className?: string }) {
  const active = sort === name
  const Icon = dir === "asc" ? ArrowUpIcon : ArrowDownIcon
  return (
    <TableHead className={className} aria-sort={active ? (dir === "asc" ? "ascending" : "descending") : "none"}>
      <button type="button" onClick={() => onSort(name)} className={cn("inline-flex items-center gap-1 hover:text-foreground", active && "text-foreground")}>
        {label}
        {active ? <Icon className="size-3.5" aria-hidden="true" /> : null}
      </button>
    </TableHead>
  )
}

export function SignupsPage() {
  const [q, setQ] = useQueryState("q")
  const [sort, setSort] = useQueryState("sort", "joined")
  const [dir, setDir] = useQueryState("dir", "desc")
  const [offset, setOffset] = useQueryState("offset", "0")
  const { search } = useLocation()
  const filters = Object.fromEntries(FILTERS.map((f) => [f.key, search.get(f.key) ?? ""]))
  const params = { q, sort, dir, ...filters }
  const { data, error, loading, reload } = useResource<{ signups: Signup[] } & Paged>(query("/api/admin/signups", { ...params, offset: Number(offset) || 0 }))
  const exportHref = query("/api/admin/signups.csv", params)
  const filtered = Boolean(q) || Object.values(filters).some(Boolean)

  const onSort = (name: SortKey) => {
    if (sort === name) setDir(dir === "asc" ? "desc" : "asc")
    else {
      setSort(name)
      setDir(name === "name" ? "asc" : "desc")
    }
  }

  return (
    <>
      <PageHeader
        title="Signups"
        description="Everyone who logged in to tty, with where they came from and how far they got."
        actions={
          <Button variant="outline" size="sm" asChild>
            <a href={exportHref} download>
              <DownloadIcon data-icon="inline-start" />
              Export CSV
            </a>
          </Button>
        }
      />
      <div className="mb-4 flex flex-col gap-3">
        <SearchBox value={q} onChange={setQ} placeholder="Search name, Slack ID or referrer" />
        <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
          {FILTERS.map((f) => (
            <Filter key={f.key} name={f.key} label={f.label} options={f.options} />
          ))}
        </div>
      </div>
      <Panel>
        {error && !data ? (
          <Failure error={error} onRetry={reload} />
        ) : !data ? (
          <RowsSkeleton columns={6} />
        ) : !data.signups.length ? (
          <Empty title={filtered ? "No signups match" : "No signups yet"} icon={UsersIcon}>
            {filtered ? "Try fewer filters." : "People show up here after they log in to tty."}
          </Empty>
        ) : (
          <>
            <div className="flex items-center justify-between border-b border-border px-4 py-2 text-xs text-muted-foreground">
              <span className="tabular-nums">
                {count(data.total)} {filtered ? "matching" : "signups"}
              </span>
              <span>The export uses these filters and leaves out email, address, birthday and phone.</span>
            </div>
            <Table className={cn(loading && "opacity-60")}>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <SortHead name="name" label="Person" sort={sort} dir={dir} onSort={onSort} />
                  <SortHead name="joined" label="Joined" sort={sort} dir={dir} onSort={onSort} className="hidden md:table-cell" />
                  <TableHead className="hidden lg:table-cell">Came from</TableHead>
                  <SortHead name="projects" label="Projects" sort={sort} dir={dir} onSort={onSort} className="text-right" />
                  <SortHead name="furthest" label="Furthest" sort={sort} dir={dir} onSort={onSort} className="hidden sm:table-cell" />
                  <SortHead name="approved" label="Approved" sort={sort} dir={dir} onSort={onSort} className="text-right" />
                  <TableHead className="hidden xl:table-cell">Hackatime</TableHead>
                  <TableHead className="hidden xl:table-cell">Identity</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.signups.map((s) => (
                  <TableRow key={s.slackId}>
                    <TableCell className="max-w-[16rem]">
                      <div className="flex items-center gap-2.5">
                        <SlackAvatar slackId={s.slackId} name={s.name} className="size-8 text-xs" />
                        <div className="min-w-0">
                          <Link to={`/users/${encodeURIComponent(s.slackId)}`} className="block truncate font-medium underline-offset-4 hover:underline">
                            {displayName(s)}
                          </Link>
                          <Mono className="text-[11.5px] text-faint">{s.slackId}</Mono>
                          <span className="block text-xs text-faint md:hidden">joined {ago(s.joinedAt)}</span>
                        </div>
                      </div>
                    </TableCell>
                    <TableCell className="hidden text-muted-foreground md:table-cell" title={dateTime(s.joinedAt)}>
                      {ago(s.joinedAt)}
                    </TableCell>
                    <TableCell className="hidden max-w-[12rem] lg:table-cell">
                      {s.referredBy ? (
                        <Link to={`/referrals?referrer=${encodeURIComponent(s.referredBy.slackId)}`} className="block truncate underline-offset-4 hover:underline">
                          {displayName(s.referredBy)}
                        </Link>
                      ) : (
                        <span className="text-faint">organic</span>
                      )}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{s.projects}</TableCell>
                    <TableCell className="hidden sm:table-cell">
                      <FurthestBadge furthest={s.furthest} />
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{s.approvedHours ? hours(s.approvedHours) : <span className="text-faint">0h</span>}</TableCell>
                    <TableCell className="hidden xl:table-cell">
                      <Yes value={s.hackatime} yes="Connected" no="No" />
                    </TableCell>
                    <TableCell className={cn("hidden xl:table-cell", IDENTITY_TEXT[s.identity][1])}>{IDENTITY_TEXT[s.identity][0]}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <Pager offset={Number(offset) || 0} total={data.total} pageSize={data.pageSize} onChange={(n) => setOffset(String(n))} />
          </>
        )}
      </Panel>
    </>
  )
}

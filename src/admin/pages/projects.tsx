import { cn } from "cn"
import { FolderGit2Icon } from "lucide-react"
import { Button } from "@/admin/components/ui/button"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/admin/components/ui/select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/admin/components/ui/table"
import { Empty, ExternalLink, Failure, PageHeader, Pager, Panel, RowsSkeleton, SearchBox, StatusBadge, Toolbar, UserLink } from "@/admin/components/common"
import { query, useResource, type Paged, type Project } from "@/admin/lib/api"
import { ago, dateTime, hours, shells } from "@/admin/lib/format"
import { Link, useQueryState } from "@/admin/lib/router"

const STATUSES = [
  ["all", "All statuses"],
  ["submitted", "In review"],
  ["changes", "Changes requested"],
  ["building", "Building"],
  ["approved", "Approved"],
  ["rejected", "Rejected"],
] as const

export function ProjectsPage() {
  const [status, setStatus] = useQueryState("status", "all")
  const [q, setQ] = useQueryState("q")
  const [offset, setOffset] = useQueryState("offset", "0")
  const { data, error, loading, reload } = useResource<{ projects: Project[] } & Paged>(
    query("/api/admin/projects", { status: status === "all" ? "" : status, q, offset: Number(offset) || 0 }),
  )

  return (
    <>
      <PageHeader title="Projects" description="Every project on tty. Decisions happen on the review page." />
      <Toolbar>
        <SearchBox value={q} onChange={setQ} placeholder="Search name, maker, repo or #id" />
        <Select value={status} onValueChange={setStatus}>
          <SelectTrigger className="w-full sm:w-48" aria-label="Filter by status">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {STATUSES.map(([value, label]) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Toolbar>
      <Panel>
        {error && !data ? (
          <Failure error={error} onRetry={reload} />
        ) : !data ? (
          <RowsSkeleton />
        ) : !data.projects.length ? (
          <Empty title={q || status !== "all" ? "No matching projects" : "No projects yet"} icon={FolderGit2Icon}>
            {q || status !== "all" ? "Try another search or status." : "Projects show up here once makers create them."}
          </Empty>
        ) : (
          <>
            <Table className={cn(loading && "opacity-60")}>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead >Project</TableHead>
                  <TableHead className="hidden md:table-cell">Maker</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Hours</TableHead>
                  <TableHead className="hidden lg:table-cell">Updated</TableHead>
                  <TableHead className="text-right">
                    <span className="sr-only">Review</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.projects.map((project) => (
                  <TableRow key={project.id}>
                    <TableCell className="max-w-[20rem]">
                      <Link to={`/review/${project.id}`} className="block truncate font-medium underline-offset-4 hover:underline">
                        {project.name}
                      </Link>
                      <span className="flex gap-3 text-xs">
                        <span className="text-faint">#{project.id}</span>
                        {project.codeUrl ? <ExternalLink href={project.codeUrl}>code</ExternalLink> : null}
                        {project.demoUrl ? <ExternalLink href={project.demoUrl}>demo</ExternalLink> : null}
                      </span>
                    </TableCell>
                    <TableCell className="hidden max-w-[12rem] md:table-cell">
                      <UserLink user={project.user} showId />
                    </TableCell>
                    <TableCell>
                      <StatusBadge status={project.status} />
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {project.status === "approved" ? `${hours(project.approvedHours)}, ${shells(project.approvedShells ?? 0)}` : project.trackedHours !== null ? <span className="text-muted-foreground">{hours(project.trackedHours)} tracked</span> : <span className="text-faint">-</span>}
                    </TableCell>
                    <TableCell className="hidden text-muted-foreground lg:table-cell" title={dateTime(project.updatedAt)}>
                      {ago(project.updatedAt)}
                    </TableCell>
                    <TableCell className="text-right">
                      <Button variant={project.status === "submitted" ? "default" : "ghost"} size="sm" asChild>
                        <Link to={`/review/${project.id}`}>{project.status === "submitted" ? "Review" : "Open"}</Link>
                      </Button>
                    </TableCell>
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

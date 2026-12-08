import * as React from "react"
import { ArrowLeftIcon, ExternalLinkIcon } from "lucide-react"
import { Badge } from "@/admin/components/ui/badge"
import { Button } from "@/admin/components/ui/button"
import { Skeleton } from "@/admin/components/ui/skeleton"
import { SlackAvatar } from "@/admin/components/slack-avatar"
import { ActivityList } from "@/admin/components/activity-list"
import { Empty, Failure, Mono, Panel, Stat, StatusBadge } from "@/admin/components/common"
import { FulfilmentPanel } from "@/admin/components/fulfilment"
import { AdjustmentsSection, ModerationSection } from "@/admin/components/user-moderation"
import { OrderTable } from "@/admin/pages/orders"
import { useResource, type Order, type UserDetail } from "@/admin/lib/api"
import { ago, date, displayName, hours, shells } from "@/admin/lib/format"
import { Link } from "@/admin/lib/router"

function Section({ title, count, children }: { title: string; count?: number; children: React.ReactNode }) {
  return (
    <section>
      <h2 className="mb-3 text-base font-semibold">
        {title}
        {count !== undefined ? <span className="ml-1.5 font-normal text-muted-foreground tabular-nums">{count}</span> : null}
      </h2>
      {children}
    </section>
  )
}

export function UserPage({ slackId }: { slackId: string }) {
  const { data, error, reload } = useResource<UserDetail>(`/api/admin/users?slackId=${encodeURIComponent(slackId)}`)
  const [orders, setOrders] = React.useState<Order[] | null>(null)
  React.useEffect(() => setOrders(data?.orders ?? null), [data])

  if (error && !data) {
    return (
      <Panel>
        <Failure error={error} onRetry={reload} />
      </Panel>
    )
  }
  if (!data) {
    return (
      <div className="grid gap-4">
        <Skeleton className="h-16 w-80 bg-card" />
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="h-24 rounded-xl bg-card" />
          ))}
        </div>
      </div>
    )
  }

  const { user, balance } = data
  return (
    <>
      <Button variant="ghost" size="sm" asChild className="-ml-2 mb-4">
        <Link to="/signups">
          <ArrowLeftIcon data-icon="inline-start" />
          Signups
        </Link>
      </Button>
      <header className="mb-6 flex flex-wrap items-center gap-4">
        <SlackAvatar slackId={user.slackId} name={user.name} className="size-14 text-xl" />
        <div className="min-w-0">
          <h1 className="truncate text-2xl font-semibold tracking-tight">{displayName(user)}</h1>
          <p className="flex flex-wrap items-center gap-x-3 text-sm text-muted-foreground">
            <Mono>{user.slackId}</Mono>
            <span>{user.joinedAt ? `joined ${date(user.joinedAt)}` : "no signup record"}</span>
            {user.banned ? <Badge variant="outline" className="border-bad/40 bg-bad/10 text-bad">Banned</Badge> : null}
            {data.flags.some((f) => !f.cleared) ? <Badge variant="outline" className="border-warn/40 bg-warn/10 text-warn">Flagged</Badge> : null}
            <a href={`https://hackclub.slack.com/team/${encodeURIComponent(user.slackId)}`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 underline-offset-4 hover:text-foreground hover:underline">
              Slack
              <ExternalLinkIcon className="size-3" />
            </a>
          </p>
        </div>
      </header>

      <div className="mb-8 grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Stat label="Approved" value={shells(balance.approved)} />
        <Stat label="Adjustments" value={shells(balance.adjustments ?? 0)} />
        <Stat label="Spent" value={shells(balance.spent)} />
        <Stat label="Available" value={shells(balance.available)} />
        <Stat
          label="Referrals"
          value={data.referrals.length}
          hint={`${data.referrals.filter((r) => r.active).length} active, ${data.referrals.filter((r) => !r.active).length} passive${data.referralCode ? `, code ${data.referralCode}` : ""}`}
        />
      </div>

      <div className="grid gap-8">
        <FulfilmentPanel slackId={data.user.slackId} />
        <AdjustmentsSection data={data} onChange={reload} />
        <ModerationSection data={data} onChange={reload} />
        <Section title="Projects" count={data.projects.length}>
          <Panel>
            {data.projects.length ? (
              <ul className="divide-y divide-border">
                {data.projects.map((project) => (
                  <li key={project.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3">
                    <div className="min-w-0">
                      <Link to={`/review/${project.id}`} className="font-medium underline-offset-4 hover:underline">
                        {project.name}
                      </Link>
                      <p className="text-xs text-faint">
                        #{project.id}, updated {ago(project.updatedAt)}
                      </p>
                      {project.makerNote && (project.status === "changes" || project.status === "rejected") ? (
                        <p className="mt-1 max-w-prose text-[13px] text-muted-foreground">Note: {project.makerNote}</p>
                      ) : null}
                    </div>
                    <div className="flex items-center gap-3">
                      {project.isUpdate ? <Badge variant="outline" className="border-info/40 bg-info/10 text-warn">Update</Badge> : null}
                      {project.status === "approved" ? <span className="text-sm tabular-nums">{shells(project.approvedShells ?? 0)}</span> : null}
                      <StatusBadge status={project.status} />
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <Empty title="No projects" />
            )}
          </Panel>
        </Section>

        <Section title="Orders" count={data.orders.length}>
          <Panel>
            {orders?.length ? (
              <OrderTable orders={orders} showUser={false} onChange={() => reload()} />
            ) : (
              <Empty title="No orders" />
            )}
          </Panel>
        </Section>

        <div className="grid gap-8 lg:grid-cols-2">
          <Section title="Referrals" count={data.referrals.length}>
            <Panel>
              {data.referredBy ? (
                <p className="border-b border-border px-4 py-3 text-sm text-muted-foreground">
                  Referred by{" "}
                  <Link to={`/users/${encodeURIComponent(data.referredBy.slackId)}`} className="text-foreground underline-offset-4 hover:underline">
                    {displayName(data.referredBy)}
                  </Link>{" "}
                  {ago(data.referredBy.at)}
                </p>
              ) : null}
              {data.referrals.length ? (
                <ul className="divide-y divide-border">
                  {data.referrals.map((r) => (
                    <li key={r.slackId} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
                      <Link to={`/users/${encodeURIComponent(r.slackId)}`} className="truncate underline-offset-4 hover:underline">
                        {displayName(r)}
                      </Link>
                      <span className="flex flex-none items-center gap-3">
                        <span className="text-xs text-faint tabular-nums">{hours(r.approvedHours)} approved</span>
                        <Badge variant="outline" className={r.active ? "border-ok/40 bg-ok/10 text-ok" : "text-muted-foreground"}>
                          {r.active ? "Active" : "Passive"}
                        </Badge>
                        <span className="hidden text-xs text-faint sm:inline">{date(r.at)}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <Empty title="Hasn't referred anyone" />
              )}
            </Panel>
          </Section>
          <Section title="Admin activity">
            <Panel>
              <ActivityList entries={data.activity} compact />
            </Panel>
          </Section>
        </div>
      </div>
    </>
  )
}

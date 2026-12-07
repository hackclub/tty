import { HistoryIcon } from "lucide-react"
import { Empty } from "@/admin/components/common"
import type { LogEntry } from "@/admin/lib/api"
import { ago, dateTime, displayName, hours, shells } from "@/admin/lib/format"
import { Link } from "@/admin/lib/router"

const VERBS: Record<string, string> = {
  "review.t1.approved": "passed T1 for",
  "review.t1.changes": "requested changes in T1 on",
  "review.t1.rejected": "rejected in T1",
  "review.t2.approved": "approved",
  "review.t2.returned": "sent back to T1",
  "review.t2.changes": "requested changes in T2 on",
  "review.t2.rejected": "rejected in T2",
  "review.t2.reverted": "reverted the approval of",
  "review.takeover": "took over the review of",
  "order.fulfil": "fulfilled",
  "order.reject": "rejected",
  "order.reopen": "reopened",
  "shop.rates": "changed the shop rates",
  "signups.export": "exported signups",
  "unified.retry": "retried the Unified push for",
  "team.add": "added to the team",
  "team.change": "changed the role of",
  "team.remove": "removed from the team",
}

function str(value: unknown) {
  return typeof value === "string" ? value : typeof value === "number" ? String(value) : ""
}

function Target({ entry }: { entry: LogEntry }) {
  const [kind, id] = entry.target.split(":")
  if (kind === "project") {
    return (
      <Link to={`/review/${id}`} className="font-medium text-foreground underline-offset-4 hover:underline">
        {str(entry.details.project) || `project #${id}`}
      </Link>
    )
  }
  if (kind === "shop") return null
  if (kind === "user") {
    return (
      <span className="font-medium">
        {id}
        {str(entry.details.to) ? ` (${str(entry.details.to)})` : ""}
      </span>
    )
  }
  if (kind === "signups") return <span className="text-muted-foreground">({typeof entry.details.rows === "number" ? entry.details.rows : "?"} rows)</span>
  if (kind === "order") {
    return (
      <Link to={`/orders/${id}`} className="font-medium text-foreground underline-offset-4 hover:underline">
        order #{id}
        {str(entry.details.prize) ? ` (${str(entry.details.prize)})` : ""}
      </Link>
    )
  }
  return <span className="font-medium">{entry.target}</span>
}

function Extra({ entry }: { entry: LogEntry }) {
  const d = entry.details
  const parts: string[] = []
  if (entry.action === "review.t2.approved" && typeof d.approvedHours === "number") {
    parts.push(typeof d.trackedHours === "number" && d.trackedHours !== d.approvedHours ? `${hours(d.approvedHours)} of ${hours(d.trackedHours)} tracked` : hours(d.approvedHours))
  }
  if (entry.action === "review.t2.reverted" && typeof d.approvedHoursBefore === "number") parts.push(`-${hours(d.approvedHoursBefore)}`)
  if (entry.action === "shop.rates" && d.after && typeof d.after === "object") {
    const after = d.after as { baseRate?: number; promoRate?: number | null }
    parts.push(`base ${after.baseRate}${after.promoRate ? `, promo ${after.promoRate}` : ", no promo"}`)
  }
  if (entry.action.startsWith("order.") && typeof d.shells === "number") parts.push(shells(d.shells))
  if (entry.action.startsWith("order.") && typeof d.hours === "number") parts.push(shells(d.hours))
  const note = str(d.note) || str(d.noteToMaker)
  return (
    <>
      {parts.length ? <span className="text-muted-foreground"> ({parts.join(", ")})</span> : null}
      {note ? <p className="mt-1 line-clamp-2 text-[13px] text-muted-foreground">"{note}"</p> : null}
    </>
  )
}

export function ActivityList({ entries, compact = false }: { entries: LogEntry[]; compact?: boolean }) {
  if (!entries.length) {
    return (
      <Empty title="No activity yet" icon={HistoryIcon}>
        Reviews and order changes made by admins are logged here.
      </Empty>
    )
  }
  return (
    <ol className="divide-y divide-border">
      {entries.map((entry) => (
        <li key={entry.id} className="flex gap-3 px-4 py-3 text-sm">
          <span className="mt-1.5 size-1.5 flex-none rounded-full bg-faint" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <p className="text-pretty">
              <span className="font-medium">{displayName(entry.actor)}</span> <span className="text-muted-foreground">{VERBS[entry.action] ?? entry.action}</span>{" "}
              <Target entry={entry} />
              {entry.user && !compact ? (
                <span className="text-muted-foreground">
                  {" "}
                  by{" "}
                  <Link to={`/users/${encodeURIComponent(entry.user.slackId)}`} className="underline-offset-4 hover:text-foreground hover:underline">
                    {displayName(entry.user)}
                  </Link>
                </span>
              ) : null}
              <Extra entry={entry} />
            </p>
          </div>
          <time dateTime={entry.at} title={dateTime(entry.at)} className="flex-none text-xs text-faint tabular-nums">
            {ago(entry.at)}
          </time>
        </li>
      ))}
    </ol>
  )
}

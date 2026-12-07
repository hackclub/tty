import * as React from "react"
import { toast } from "sonner"
import { ShieldIcon } from "lucide-react"
import { Badge } from "@/admin/components/ui/badge"
import { Button } from "@/admin/components/ui/button"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/admin/components/ui/alert-dialog"
import { Input } from "@/admin/components/ui/input"
import { Label } from "@/admin/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/admin/components/ui/select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/admin/components/ui/table"
import { Empty, Failure, Mono, PageHeader, Panel, RowsSkeleton, Section } from "@/admin/components/common"
import { post, useResource } from "@/admin/lib/api"
import { date } from "@/admin/lib/format"

type Role = "admin" | "reviewer"
type Member = { slackId: string; name: string | null; role: Role; owner: boolean; grantedBy: string | null; grantedAt: string | null; banned: boolean }
type Team = { members: Member[]; roles: Role[] }
type Pending = { kind: "change"; member: Member; role: Role } | { kind: "remove"; member: Member } | { kind: "add"; slackId: string; role: Role }

const SLACK_ID = /^[UW][A-Z0-9]{8,11}$/
const ROLE_HELP: Record<Role, string> = {
  admin: "everything, including orders, shop settings and the team",
  reviewer: "the T1 and T2 review queues and project reviews only",
}

function who(member: { name: string | null; slackId: string }) {
  return member.name ?? member.slackId
}

export function TeamPage() {
  const { data, error, reload } = useResource<Team>("/api/admin/team")
  const me = useResource<{ admin: { slackId: string } }>("/api/admin/me")
  const [team, setTeam] = React.useState<Team | null>(null)
  const [slackId, setSlackId] = React.useState("")
  const [role, setRole] = React.useState<Role>("reviewer")
  const [pending, setPending] = React.useState<Pending | null>(null)
  const [busy, setBusy] = React.useState(false)
  React.useEffect(() => setTeam(data), [data])

  const id = slackId.trim().toUpperCase()
  const idProblem = id && !SLACK_ID.test(id) ? "That isn't a Slack user ID. It looks like U0123ABCD." : null
  const self = me.data?.admin.slackId
  const iAmOwner = Boolean(team?.members.find((m) => m.slackId === self)?.owner)

  const run = async () => {
    if (!pending) return
    setBusy(true)
    try {
      const next =
        pending.kind === "remove"
          ? await post<Team>("/api/admin/team/remove", { slackId: pending.member.slackId })
          : await post<Team>("/api/admin/team", { slackId: pending.kind === "add" ? pending.slackId : pending.member.slackId, role: pending.role })
      setTeam(next)
      if (pending.kind === "add") setSlackId("")
      toast.success(pending.kind === "remove" ? "Removed from the team" : "Saved", { description: "The change is in the activity log." })
      setPending(null)
    } catch (err) {
      toast.error("Couldn't change the team", { description: err instanceof Error ? err.message : String(err) })
    } finally {
      setBusy(false)
    }
  }

  const known = (sid: string) => team?.members.find((m) => m.slackId === sid)

  return (
    <>
      <PageHeader title="Team" description="Who can open this panel. Owners come from ADMIN_SLACK_IDS and can't be changed here. Reviewers only see the review queues. Only owners can add, change or remove people." />
      {iAmOwner ? <Section title="Add someone" className="mb-6">
        <form
          className="flex flex-col gap-3 sm:flex-row sm:items-end"
          onSubmit={(event) => {
            event.preventDefault()
            if (!id || idProblem) return
            setPending({ kind: "add", slackId: id, role })
          }}
        >
          <div className="grid flex-1 gap-1.5">
            <Label htmlFor="team-slack-id">Slack ID</Label>
            <Input id="team-slack-id" value={slackId} onChange={(e) => setSlackId(e.target.value)} placeholder="U0123ABCD" autoComplete="off" spellCheck={false} className="font-mono" />
          </div>
          <div className="grid gap-1.5 sm:w-40">
            <Label htmlFor="team-role">Role</Label>
            <Select value={role} onValueChange={(v) => setRole(v as Role)}>
              <SelectTrigger id="team-role" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="reviewer">Reviewer</SelectItem>
                {iAmOwner ? <SelectItem value="admin">Admin</SelectItem> : null}
              </SelectContent>
            </Select>
          </div>
          <Button type="submit" disabled={!id || Boolean(idProblem)}>
            Add
          </Button>
        </form>
        {idProblem ? <p className="mt-2 text-xs text-muted-foreground">{idProblem}</p> : null}
      </Section> : null}

      <Panel>
        {error && !team ? (
          <Failure error={error} onRetry={reload} />
        ) : !team ? (
          <RowsSkeleton columns={3} />
        ) : !team.members.length ? (
          <Empty title="Nobody yet" icon={ShieldIcon}>
            Set ADMIN_SLACK_IDS to give the first person access.
          </Empty>
        ) : (
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead >Person</TableHead>
                <TableHead>Role</TableHead>
                <TableHead className="hidden md:table-cell">Added</TableHead>
                <TableHead className="text-right">
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {team.members.map((m) => {
                const locked = m.owner || m.slackId === self || !iAmOwner
                return (
                  <TableRow key={m.slackId}>
                    <TableCell className="whitespace-normal">
                      <span className="block font-medium">{m.name ?? <span className="text-muted-foreground">has not signed in yet</span>}</span>
                      <Mono className="text-[11.5px] text-faint">{m.slackId}</Mono>
                      {m.banned ? <span className="ml-2 text-xs text-bad">banned, no access</span> : null}
                    </TableCell>
                    <TableCell>
                      {locked ? (
                        <span className="flex items-center gap-2">
                          <span className="capitalize">{m.role}</span>
                          {m.owner ? (
                            <Badge variant="outline" className="h-5 rounded-full px-2 text-[11px]">
                              owner
                            </Badge>
                          ) : m.slackId === self ? (
                            <span className="text-xs text-faint">you</span>
                          ) : (
                            <span className="text-xs text-faint">only owners change roles</span>
                          )}
                        </span>
                      ) : (
                        <Select value={m.role} onValueChange={(v) => v !== m.role && setPending({ kind: "change", member: m, role: v as Role })}>
                          <SelectTrigger className="w-32" aria-label={`Role for ${who(m)}`}>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="reviewer">Reviewer</SelectItem>
                            {iAmOwner ? <SelectItem value="admin">Admin</SelectItem> : null}
                          </SelectContent>
                        </Select>
                      )}
                    </TableCell>
                    <TableCell className="hidden text-muted-foreground md:table-cell">{m.grantedAt ? `${date(m.grantedAt)} by ${m.grantedBy ?? "?"}` : "ADMIN_SLACK_IDS"}</TableCell>
                    <TableCell className="text-right">
                      {locked ? null : (
                        <Button variant="ghost" size="sm" onClick={() => setPending({ kind: "remove", member: m })}>
                          Remove
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        )}
      </Panel>

      <AlertDialog open={Boolean(pending)} onOpenChange={(open) => !open && !busy && setPending(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {pending?.kind === "remove" ? `Remove ${who(pending.member)}?` : pending?.kind === "change" ? `Make ${who(pending.member)} ${pending.role === "admin" ? "an admin" : "a reviewer"}?` : pending ? `Add ${known(pending.slackId)?.name ?? pending.slackId} as ${pending.role === "admin" ? "an admin" : "a reviewer"}?` : ""}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {pending?.kind === "remove"
                ? "They lose access to the admin panel within a few seconds."
                : pending
                  ? `${pending.role === "admin" ? "Admins" : "Reviewers"} can use ${ROLE_HELP[pending.role]}.`
                  : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              onClick={(event) => {
                event.preventDefault()
                run()
              }}
            >
              {busy ? "Saving..." : pending?.kind === "remove" ? "Remove" : "Confirm"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

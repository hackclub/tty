import * as React from "react"
import { toast } from "sonner"
import { PlusIcon, TrophyIcon } from "lucide-react"
import { Badge } from "@/admin/components/ui/badge"
import { Button } from "@/admin/components/ui/button"
import { Checkbox } from "@/admin/components/ui/checkbox"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/admin/components/ui/dialog"
import { Input } from "@/admin/components/ui/input"
import { Label } from "@/admin/components/ui/label"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/admin/components/ui/table"
import { Textarea } from "@/admin/components/ui/textarea"
import { Empty, Failure, Mono, PageHeader, Panel, RowsSkeleton } from "@/admin/components/common"
import { post, put, useOwner, useResource } from "@/admin/lib/api"
import { dateTime } from "@/admin/lib/format"

type Challenge = {
  slug: string
  title: string
  description: string
  multiplier: number
  startsAt: string
  endsAt: string
  active: boolean
  running: boolean
  entries?: number
  shipped?: number
  shellsPerHour?: number
}
type ChallengeList = { challenges: Challenge[]; baseRate: number; limits: { title: number; description: number; minMultiplier: number; maxMultiplier: number } }

type Draft = { slug: string; title: string; description: string; multiplier: string; startsAt: string; endsAt: string; active: boolean }

function local(iso: string | null) {
  if (!iso) return ""
  const d = new Date(iso)
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function draftOf(challenge: Challenge | null): Draft {
  if (!challenge) {
    const start = new Date()
    const end = new Date(start.getTime() + 7 * 86_400_000)
    return { slug: "", title: "", description: "", multiplier: "1.10", startsAt: local(start.toISOString()), endsAt: local(end.toISOString()), active: true }
  }
  return {
    slug: challenge.slug,
    title: challenge.title,
    description: challenge.description,
    multiplier: challenge.multiplier.toFixed(2),
    startsAt: local(challenge.startsAt),
    endsAt: local(challenge.endsAt),
    active: challenge.active,
  }
}

function stateOf(challenge: Challenge) {
  if (challenge.running) return { label: "Running", tone: "border-ok/40 bg-ok/10 text-ok" }
  if (!challenge.active) return { label: "Closed", tone: "text-faint" }
  if (new Date(challenge.startsAt).getTime() > Date.now()) return { label: "Scheduled", tone: "border-info/40 bg-info/10 text-info" }
  return { label: "Ended", tone: "text-muted-foreground" }
}

const perHour = (baseRate: number, multiplier: number) => Math.round(baseRate * multiplier * 100) / 100

function ChallengeDialog({ challenge, limits, baseRate, open, onClose, onSaved }: { challenge: Challenge | null; limits: ChallengeList["limits"]; baseRate: number; open: boolean; onClose: () => void; onSaved: () => void }) {
  const creating = challenge === null
  const [draft, setDraft] = React.useState<Draft>(() => draftOf(challenge))
  const [busy, setBusy] = React.useState(false)
  React.useEffect(() => {
    if (open) setDraft(draftOf(challenge))
  }, [open, challenge])
  const set = (key: keyof Draft) => (value: string | boolean) => setDraft((d) => ({ ...d, [key]: value }))

  const multiplier = Number(draft.multiplier)
  const problems = [
    !draft.title.trim() ? "Add a title" : null,
    !Number.isFinite(multiplier) || multiplier < limits.minMultiplier || multiplier > limits.maxMultiplier || Math.round(multiplier * 100) / 100 !== multiplier
      ? `The multiplier must be from ${limits.minMultiplier} to ${limits.maxMultiplier}, with at most 2 decimals`
      : null,
    !draft.startsAt || !draft.endsAt ? "Pick when it starts and ends" : null,
    draft.startsAt && draft.endsAt && new Date(draft.endsAt) <= new Date(draft.startsAt) ? "It has to end after it starts" : null,
  ].filter(Boolean) as string[]

  const save = async (event: React.FormEvent) => {
    event.preventDefault()
    if (problems.length) return
    setBusy(true)
    try {
      const body = {
        title: draft.title.trim(),
        description: draft.description.trim(),
        multiplier,
        startsAt: new Date(draft.startsAt).toISOString(),
        endsAt: new Date(draft.endsAt).toISOString(),
        active: draft.active,
      }
      if (creating) await post("/api/admin/challenges", { ...body, ...(draft.slug.trim() && { slug: draft.slug.trim() }) })
      else await put(`/api/admin/challenges?slug=${encodeURIComponent(challenge.slug)}`, body)
      toast.success(creating ? "Created the challenge" : "Saved the challenge", { description: "The change is in the activity log." })
      onSaved()
      onClose()
    } catch (err) {
      toast.error("Couldn't save", { description: err instanceof Error ? err.message : String(err) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && !next && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <form onSubmit={save} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{creating ? "New challenge" : `Edit ${challenge.title}`}</DialogTitle>
            <DialogDescription>
              Projects entered in the challenge and shipped before the end earn the multiplier on the hours tracked during the challenge, as a separate ledger entry. Unified always gets the real hours. The end is never extended automatically.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-1.5">
            <Label htmlFor="challenge-title">Title</Label>
            <Input id="challenge-title" value={draft.title} maxLength={limits.title} onChange={(e) => set("title")(e.target.value)} required />
          </div>
          {creating ? (
            <div className="grid gap-1.5">
              <Label htmlFor="challenge-slug">Slug</Label>
              <Input id="challenge-slug" value={draft.slug} maxLength={60} placeholder="made from the title" onChange={(e) => set("slug")(e.target.value)} />
            </div>
          ) : null}
          <div className="grid gap-1.5">
            <Label htmlFor="challenge-description">Description</Label>
            <Textarea id="challenge-description" rows={3} value={draft.description} maxLength={limits.description} onChange={(e) => set("description")(e.target.value)} />
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="grid gap-1.5">
              <Label htmlFor="challenge-multiplier">Multiplier</Label>
              <Input id="challenge-multiplier" type="number" inputMode="decimal" step={0.01} min={limits.minMultiplier} max={limits.maxMultiplier} value={draft.multiplier} onChange={(e) => set("multiplier")(e.target.value)} required />
              <p className="text-xs text-muted-foreground">{Number.isFinite(multiplier) ? `${multiplier}x = ${perHour(baseRate, multiplier)} shells per hour at the current base rate of ${baseRate}` : ""}</p>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="challenge-start">Starts</Label>
              <Input id="challenge-start" type="datetime-local" value={draft.startsAt} onChange={(e) => set("startsAt")(e.target.value)} required />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="challenge-end">Ends</Label>
              <Input id="challenge-end" type="datetime-local" value={draft.endsAt} onChange={(e) => set("endsAt")(e.target.value)} required />
            </div>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={draft.active} onCheckedChange={(value) => set("active")(value === true)} />
            Active, makers can enter it while it is running
          </label>
          {problems.length ? <p className="text-sm text-warn">{problems[0]}</p> : null}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || problems.length > 0}>
              {busy ? "Saving" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function ChallengesPage() {
  const { data, error, loading, reload } = useResource<ChallengeList>("/api/admin/challenges")
  const [editing, setEditing] = React.useState<Challenge | null | undefined>(undefined)
  const owner = useOwner() === true
  const edit = (challenge: Challenge | null) => {
    if (owner) setEditing(challenge)
  }

  return (
    <>
      <PageHeader
        title="Challenges"
        description={`Time-boxed events (a launch week is a challenge, there is no event rate) makers can enter from the project form before shipping.${owner ? "" : " Only owners can create or change them."}`}
        actions={
          owner ? (
            <Button size="sm" onClick={() => edit(null)} disabled={!data}>
              <PlusIcon data-icon="inline-start" />
              New challenge
            </Button>
          ) : null
        }
      />
      <Panel>
        {error && !data ? (
          <Failure error={error} onRetry={reload} />
        ) : loading && !data ? (
          <RowsSkeleton rows={4} columns={5} />
        ) : !data?.challenges.length ? (
          <Empty title="No challenges yet" icon={TrophyIcon}>
            Create one to give shipped projects a shell multiplier for a limited time.
          </Empty>
        ) : (
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="pl-4">Challenge</TableHead>
                <TableHead>State</TableHead>
                <TableHead className="text-right">Multiplier</TableHead>
                <TableHead>Window</TableHead>
                <TableHead className="pr-4 text-right">Entered / shipped in time</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.challenges.map((challenge) => {
                const state = stateOf(challenge)
                return (
                  <TableRow key={challenge.slug} className={owner ? "cursor-pointer" : undefined} onClick={() => edit(challenge)}>
                    <TableCell className="max-w-[20rem] pl-4">
                      <button type="button" className="block truncate text-left font-medium underline-offset-4 hover:underline" onClick={() => edit(challenge)}>
                        {challenge.title}
                      </button>
                      <Mono className="text-xs text-faint">{challenge.slug}</Mono>
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline" className={state.tone}>
                        {state.label}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{challenge.multiplier.toFixed(2)}x = {challenge.shellsPerHour ?? perHour(data.baseRate, challenge.multiplier)} shells per hour</TableCell>
                    <TableCell className="text-muted-foreground">
                      {dateTime(challenge.startsAt)} to {dateTime(challenge.endsAt)}
                    </TableCell>
                    <TableCell className="pr-4 text-right tabular-nums">
                      {challenge.entries ?? 0} / {challenge.shipped ?? 0}
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        )}
      </Panel>
      {data && owner ? <ChallengeDialog challenge={editing ?? null} limits={data.limits} baseRate={data.baseRate} open={editing !== undefined} onClose={() => setEditing(undefined)} onSaved={reload} /> : null}
    </>
  )
}

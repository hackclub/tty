import * as React from "react"
import { toast } from "sonner"
import { FlagIcon, MinusIcon, PlusIcon, ShieldBanIcon } from "lucide-react"
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/admin/components/ui/alert-dialog"
import { Badge } from "@/admin/components/ui/badge"
import { Button } from "@/admin/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/admin/components/ui/dialog"
import { Input } from "@/admin/components/ui/input"
import { Label } from "@/admin/components/ui/label"
import { Textarea } from "@/admin/components/ui/textarea"
import { Empty, Panel, Section } from "@/admin/components/common"
import { post, type UserDetail } from "@/admin/lib/api"
import { ago, displayName, shells } from "@/admin/lib/format"
import { Link } from "@/admin/lib/router"

const KIND_LABEL = { manual: "Manual", referral_reward: "Referral reward", correction: "Correction" } as const

function message(err: unknown) {
  return err instanceof Error ? err.message : String(err)
}

export function AdjustmentsSection({ data, onChange }: { data: UserDetail; onChange: () => void }) {
  const [open, setOpen] = React.useState<"grant" | "deduct" | null>(null)
  const [amount, setAmount] = React.useState("")
  const [reason, setReason] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  const slackId = data.user.slackId
  const value = Number(amount)
  const valid = Number.isFinite(value) && value > 0 && Math.round(value * 100) / 100 === value && reason.trim().length >= 3

  async function save() {
    if (!open || !valid || busy) return
    setBusy(true)
    try {
      const signed = open === "grant" ? value : -value
      const result = await post<{ balance: { available: number } }>(`/api/admin/users/adjust?slackId=${encodeURIComponent(slackId)}`, { amount: signed, reason: reason.trim() })
      toast.success(open === "grant" ? `Granted ${shells(value)}` : `Deducted ${shells(value)}`, { description: `${displayName(data.user)} has ${shells(result.balance.available)} available` })
      setOpen(null)
      setAmount("")
      setReason("")
      onChange()
    } catch (err) {
      toast.error("Couldn't adjust the balance", { description: message(err) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Section
      title="Shell adjustments"
      description="Grants and deductions on top of approved hours. A deduction can't take the balance below zero."
      actions={
        <>
          <Button size="sm" variant="outline" onClick={() => setOpen("grant")}>
            <PlusIcon data-icon="inline-start" />
            Grant
          </Button>
          <Button size="sm" variant="outline" onClick={() => setOpen("deduct")}>
            <MinusIcon data-icon="inline-start" />
            Deduct
          </Button>
        </>
      }
    >
      <Panel>
        {data.adjustments.length ? (
          <ul className="divide-y divide-border">
            {data.adjustments.map((a) => (
              <li key={a.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 py-3 text-sm">
                <div className="min-w-0">
                  <p className="text-pretty">{a.reason}</p>
                  <p className="text-xs text-faint">
                    {KIND_LABEL[a.kind]}, by {displayName(a.by)}, {ago(a.createdAt)}
                  </p>
                </div>
                <span className={a.amount > 0 ? "font-medium text-ok tabular-nums" : "font-medium text-bad tabular-nums"}>
                  {a.amount > 0 ? "+" : "-"}
                  {shells(Math.abs(a.amount))}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <Empty title="No adjustments" />
        )}
      </Panel>
      <Dialog open={Boolean(open)} onOpenChange={(next) => !busy && !next && setOpen(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{open === "grant" ? "Grant shells" : "Deduct shells"}</DialogTitle>
            <DialogDescription>
              {open === "grant" ? "Adds to" : "Takes from"} {displayName(data.user)}'s balance of {shells(data.balance.available)}. The reason is shown to them in the shop.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <div className="grid gap-1.5 sm:max-w-40">
              <Label htmlFor="adjust-amount">Shells</Label>
              <Input id="adjust-amount" type="number" inputMode="decimal" min={0.01} step={0.01} value={amount} onChange={(e) => setAmount(e.target.value)} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="adjust-reason">Reason</Label>
              <Textarea id="adjust-reason" rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(null)} disabled={busy}>
              Cancel
            </Button>
            <Button variant={open === "deduct" ? "destructive" : "default"} onClick={save} disabled={!valid || busy}>
              {busy ? "Saving..." : open === "grant" ? "Grant" : "Deduct"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Section>
  )
}

export function ModerationSection({ data, onChange }: { data: UserDetail; onChange: () => void }) {
  const [banning, setBanning] = React.useState(false)
  const [unbanning, setUnbanning] = React.useState(false)
  const [flagging, setFlagging] = React.useState(false)
  const [text, setText] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  const slackId = data.user.slackId
  const q = `slackId=${encodeURIComponent(slackId)}`
  const activeBan = data.bans.find((b) => !b.liftedAt) ?? null
  const flags = data.flags.filter((f) => !f.cleared)
  const valid = text.trim().length >= 3

  async function run(path: string, body: unknown, done: string, close: () => void) {
    if (busy) return
    setBusy(true)
    try {
      await post(path, body)
      toast.success(done)
      close()
      setText("")
      onChange()
    } catch (err) {
      toast.error("That didn't work", { description: message(err) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Section
      title="Moderation"
      description="A ban logs them out of the site, API and chat and stops them holding a role. Their reviews and orders stay, flagged. A flag is only a note for admins."
      actions={
        <>
          <Button size="sm" variant="outline" onClick={() => setFlagging(true)}>
            <FlagIcon data-icon="inline-start" />
            Flag
          </Button>
          {activeBan ? (
            <Button size="sm" variant="outline" onClick={() => setUnbanning(true)}>
              Unban
            </Button>
          ) : (
            <Button size="sm" variant="destructive" onClick={() => setBanning(true)}>
              <ShieldBanIcon data-icon="inline-start" />
              Ban
            </Button>
          )}
        </>
      }
    >
      <div className="grid gap-4">
        {activeBan ? (
          <div className="rounded-lg border border-bad/40 bg-bad/10 px-4 py-3 text-sm">
            <p className="font-medium text-bad">Banned {ago(activeBan.at)} by {displayName(activeBan.bannedBy)}</p>
            <p className="mt-1 text-pretty">{activeBan.reason}</p>
          </div>
        ) : data.user.banned ? (
          <p className="text-sm text-bad">Blocked by BANNED_SLACK_IDS on the server. Lift it there.</p>
        ) : null}
        <Panel>
          {flags.length ? (
            <ul className="divide-y divide-border">
              {flags.map((f) => (
                <li key={f.id} className="flex items-start justify-between gap-4 px-4 py-3 text-sm">
                  <div className="min-w-0">
                    <p className="text-pretty">{f.note}</p>
                    <p className="text-xs text-faint">
                      {displayName(f.by)}, {ago(f.createdAt)}
                    </p>
                  </div>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => run(`/api/admin/users/unflag?${q}&id=${f.id}`, {}, "Cleared the flag", () => {})}>
                    Clear
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <Empty title="No flags" />
          )}
        </Panel>
        {data.bans.length ? (
          <details className="text-sm text-muted-foreground">
            <summary className="cursor-pointer">Ban history</summary>
            <ul className="mt-2 grid gap-1.5">
              {data.bans.map((b) => (
                <li key={b.id}>
                  <Badge variant="outline" className="mr-2">
                    {b.liftedAt ? "Lifted" : "Active"}
                  </Badge>
                  {b.reason}, by{" "}
                  <Link to={`/users/${encodeURIComponent(b.bannedBy.slackId)}`} className="underline-offset-4 hover:underline">
                    {displayName(b.bannedBy)}
                  </Link>
                  , {ago(b.at)}
                </li>
              ))}
            </ul>
          </details>
        ) : null}
      </div>

      <Dialog open={banning} onOpenChange={(next) => !busy && setBanning(next)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Ban {displayName(data.user)}?</DialogTitle>
            <DialogDescription>They're logged out within seconds and can't log in again until you unban them. Any team role is removed.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-1.5">
            <Label htmlFor="ban-reason">Reason</Label>
            <Textarea id="ban-reason" rows={3} maxLength={500} value={text} onChange={(e) => setText(e.target.value)} />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setBanning(false)} disabled={busy}>
              Cancel
            </Button>
            <Button variant="destructive" disabled={!valid || busy} onClick={() => run(`/api/admin/users/ban?${q}`, { reason: text.trim() }, "Banned", () => setBanning(false))}>
              {busy ? "Saving..." : "Ban"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={flagging} onOpenChange={(next) => !busy && setFlagging(next)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Flag {displayName(data.user)}</DialogTitle>
            <DialogDescription>A note admins see on this user. It changes nothing for them.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-1.5">
            <Label htmlFor="flag-note">Note</Label>
            <Textarea id="flag-note" rows={3} maxLength={500} value={text} onChange={(e) => setText(e.target.value)} />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setFlagging(false)} disabled={busy}>
              Cancel
            </Button>
            <Button disabled={!valid || busy} onClick={() => run(`/api/admin/users/flag?${q}`, { note: text.trim() }, "Flagged", () => setFlagging(false))}>
              {busy ? "Saving..." : "Add flag"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={unbanning} onOpenChange={(next) => !busy && setUnbanning(next)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Unban {displayName(data.user)}?</AlertDialogTitle>
            <AlertDialogDescription>They can log in again. Roles removed by the ban aren't restored.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <Button disabled={busy} onClick={() => run(`/api/admin/users/unban?${q}`, {}, "Unbanned", () => setUnbanning(false))}>
              {busy ? "Saving..." : "Unban"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Section>
  )
}

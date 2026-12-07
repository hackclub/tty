import * as React from "react"
import { toast } from "sonner"
import { BanIcon, PackageCheckIcon, RotateCcwIcon, XIcon } from "lucide-react"
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/admin/components/ui/alert-dialog"
import { Button } from "@/admin/components/ui/button"
import { Label } from "@/admin/components/ui/label"
import { Textarea } from "@/admin/components/ui/textarea"
import { post, type Balance, type Order, type OrderStatus } from "@/admin/lib/api"
import { displayName, shells } from "@/admin/lib/format"

export type OrderAction = "fulfil" | "reject" | "cancel" | "reopen"

const ORDER_ACTIONS: Record<OrderAction, { label: string; from: OrderStatus[]; icon: React.ComponentType; destructive?: boolean }> = {
  fulfil: { label: "Fulfil", from: ["pending"], icon: PackageCheckIcon },
  reject: { label: "Reject", from: ["pending", "fulfilled"], icon: XIcon, destructive: true },
  cancel: { label: "Cancel order", from: ["pending", "fulfilled"], icon: BanIcon, destructive: true },
  reopen: { label: "Reopen", from: ["fulfilled", "rejected", "cancelled"], icon: RotateCcwIcon },
}

type Result = { order: Order; balance: Balance }

function describe(action: OrderAction, order: Order) {
  const who = displayName(order.user)
  const cost = shells(order.shells)
  if (action === "fulfil") return `Mark this order as sent and DM ${who}. Their balance doesn't change.`
  if (action === "reject") return `${cost} goes back to ${who}'s balance and they get a DM with your reason. They won't get this prize.`
  if (action === "cancel") return `${cost} goes back to ${who}'s balance and they get a DM. Use this when the order can't be done.`
  if (order.status === "fulfilled") return `Moves the order back to pending. ${who}'s balance doesn't change.`
  return `Takes ${cost} from ${who}'s balance again. This fails if they no longer have enough unspent shells.`
}

export function OrderActions({ order, onDone }: { order: Order; onDone: (result: Result) => void }) {
  const [action, setAction] = React.useState<OrderAction | null>(null)
  const [note, setNote] = React.useState("")
  const [secret, setSecret] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  const available = (Object.keys(ORDER_ACTIONS) as OrderAction[]).filter((key) => ORDER_ACTIONS[key].from.includes(order.status))

  async function confirm() {
    if (!action || busy) return
    setBusy(true)
    try {
      const result = await post<Result>(`/api/admin/orders/decide?id=${order.id}`, {
        action,
        note: note.trim(),
        ...(action === "fulfil" && { fulfilmentNote: secret.trim() }),
      })
      const verb = action === "fulfil" ? "Fulfilled" : action === "reject" ? "Rejected" : action === "cancel" ? "Cancelled" : "Reopened"
      const dm = (result as Result & { dm?: { status: string; detail: string } | null }).dm
      toast.success(`${verb} order #${order.id}`, {
        description: `${displayName(result.order.user)} has ${shells(result.balance.available)} available${dm ? `. DM ${dm.status}${dm.status === "sent" ? "" : `: ${dm.detail}`}` : ""}`,
      })
      onDone(result)
      setAction(null)
    } catch (err) {
      toast.error(`Couldn't update order #${order.id}`, { description: err instanceof Error ? err.message : String(err) })
    } finally {
      setBusy(false)
    }
  }

  const spec = action ? ORDER_ACTIONS[action] : null

  return (
    <div className="flex justify-end gap-1.5">
      {available.map((key) => {
        const item = ORDER_ACTIONS[key]
        const Icon = item.icon
        return (
          <Button
            key={key}
            size="sm"
            variant={key === "fulfil" ? "default" : item.destructive ? "destructive" : "outline"}
            onClick={() => {
              setNote("")
              setSecret(order.fulfilmentNote ?? "")
              setAction(key)
            }}
          >
            <Icon data-icon="inline-start" />
            {item.label}
          </Button>
        )
      })}
      <AlertDialog open={Boolean(action)} onOpenChange={(open) => !open && !busy && setAction(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {spec?.label} order #{order.id}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              {order.quantity > 1 ? `${order.quantity} x ` : ""}
              {order.prizeName} for {shells(order.shells)}. {action ? describe(action, order) : null}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {action === "reject" || action === "cancel" ? (
            <div className="grid gap-2">
              <Label htmlFor="order-note">
                Reason <span className="font-normal text-faint">{action === "reject" ? "required, sent to the maker" : "optional, sent to the maker"}</span>
              </Label>
              <Textarea id="order-note" value={note} onChange={(event) => setNote(event.target.value)} rows={2} maxLength={1000} />
            </div>
          ) : null}
          {action === "fulfil" ? (
            <div className="grid gap-2">
              <Label htmlFor="order-secret">
                Note for the maker <span className="font-normal text-faint">optional, a gift card code, license key, tracking number or message. Only they and admins can read it.</span>
              </Label>
              <Textarea id="order-secret" value={secret} onChange={(event) => setSecret(event.target.value)} rows={3} maxLength={2000} />
            </div>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <Button variant={spec?.destructive ? "destructive" : "default"} onClick={confirm} disabled={busy || (action === "reject" && !note.trim())}>
              {busy ? "Saving..." : spec?.label}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

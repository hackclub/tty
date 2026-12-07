import * as React from "react"
import { toast } from "sonner"
import { Button } from "@/admin/components/ui/button"
import { Label } from "@/admin/components/ui/label"
import { Textarea } from "@/admin/components/ui/textarea"
import { Section } from "@/admin/components/common"
import { post, type Order } from "@/admin/lib/api"

export function FulfilmentNote({ order, onSaved }: { order: Order; onSaved: (order: Order) => void }) {
  const saved = order.fulfilmentNote ?? ""
  const [value, setValue] = React.useState(saved)
  const [busy, setBusy] = React.useState(false)
  React.useEffect(() => setValue(saved), [saved, order.id])

  async function save() {
    setBusy(true)
    try {
      const result = await post<{ order: Order }>(`/api/admin/orders/fulfilment?id=${encodeURIComponent(order.id)}`, { note: value.trim() })
      toast.success(value.trim() ? "Saved the note" : "Cleared the note")
      onSaved({ ...order, ...result.order })
    } catch (err) {
      toast.error("Couldn't save the note", { description: err instanceof Error ? err.message : String(err) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Section title="Note for the maker" description="A gift card code, license key, tracking number or message. It's stored encrypted and shown only to the maker on their shop page and to admins.">
      <div className="grid gap-2">
        <Label htmlFor="fulfilment-note" className="sr-only">
          Note for the maker
        </Label>
        <Textarea id="fulfilment-note" rows={3} maxLength={2000} value={value} onChange={(e) => setValue(e.target.value)} />
        <div>
          <Button size="sm" onClick={save} disabled={busy || value.trim() === saved}>
            {busy ? "Saving..." : "Save note"}
          </Button>
        </div>
      </div>
    </Section>
  )
}

import * as React from "react"
import { toast } from "sonner"
import { Button } from "@/admin/components/ui/button"
import { Input } from "@/admin/components/ui/input"
import { Label } from "@/admin/components/ui/label"
import { Section } from "@/admin/components/common"
import { post, useResource } from "@/admin/lib/api"
import { shells } from "@/admin/lib/format"

type Reward = { shells: number; max: number }

export function ReferralReward() {
  const { data, reload } = useResource<Reward>("/api/admin/referral-reward")
  const [value, setValue] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  React.useEffect(() => {
    if (data) setValue(String(data.shells))
  }, [data])
  if (!data) return null

  const n = Number(value)
  const valid = value.trim() !== "" && Number.isFinite(n) && n >= 0 && n <= data.max && Math.round(n * 100) / 100 === n

  async function save() {
    setBusy(true)
    try {
      await post<Reward>("/api/admin/referral-reward", { shells: n })
      toast.success(n > 0 ? `Referrers now get ${shells(n)}` : "Referral rewards are off", { description: "The change is in the activity log." })
      reload()
    } catch (err) {
      toast.error("Couldn't save", { description: err instanceof Error ? err.message : String(err) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Section
      title="Referral reward"
      description="Shells the referrer gets, once per person, when someone they referred reaches 2 approved hours. 0 turns it off. Never paid for self-referrals or banned users."
      className="mt-8"
    >
      <div className="flex flex-wrap items-end gap-3">
        <div className="grid gap-1.5 sm:w-40">
          <Label htmlFor="referral-reward">Shells per active referral</Label>
          <Input id="referral-reward" type="number" inputMode="decimal" min={0} max={data.max} step={0.01} value={value} onChange={(e) => setValue(e.target.value)} />
        </div>
        <Button onClick={save} disabled={!valid || busy || n === data.shells}>
          {busy ? "Saving..." : "Save"}
        </Button>
      </div>
      {!valid ? <p className="mt-2 text-xs text-muted-foreground">Enter 0 to {data.max} shells with at most 2 decimals.</p> : null}
    </Section>
  )
}

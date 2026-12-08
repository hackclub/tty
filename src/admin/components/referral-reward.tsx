import * as React from "react"
import { toast } from "sonner"
import { Button } from "@/admin/components/ui/button"
import { Input } from "@/admin/components/ui/input"
import { Label } from "@/admin/components/ui/label"
import { Section } from "@/admin/components/common"
import { post, useResource } from "@/admin/lib/api"

type Rewards = { active: number; passive: number; max: number }

const validAmount = (value: string, max: number) => {
  const n = Number(value)
  return value.trim() !== "" && Number.isFinite(n) && n >= 0 && n <= max && Math.round(n * 100) / 100 === n
}

export function ReferralReward() {
  const { data, reload } = useResource<Rewards>("/api/admin/referral-reward")
  const [passive, setPassive] = React.useState("")
  const [active, setActive] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  React.useEffect(() => {
    if (data) {
      setPassive(String(data.passive))
      setActive(String(data.active))
    }
  }, [data])
  if (!data) return null

  const valid = validAmount(passive, data.max) && validAmount(active, data.max)
  const changed = Number(passive) !== data.passive || Number(active) !== data.active

  async function save() {
    setBusy(true)
    try {
      await post<Rewards>("/api/admin/referral-reward", { passive: Number(passive), active: Number(active) })
      toast.success("Referral rewards saved", { description: "The change is in the activity log." })
      reload()
    } catch (err) {
      toast.error("Couldn't save", { description: err instanceof Error ? err.message : String(err) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Section
      title="Referral rewards"
      description="Shells the referrer gets, once per referred person. 0 turns a reward off. Never paid for self-referrals or banned users. The signup reward needs the referred person to have a verified Hack Club identity, so it can be paid on a later login."
      className="mt-8"
    >
      <div className="flex flex-wrap items-end gap-3">
        <div className="grid gap-1.5 sm:w-52">
          <Label htmlFor="referral-reward-passive">Signed up through the link</Label>
          <Input id="referral-reward-passive" type="number" inputMode="decimal" min={0} max={data.max} step={0.01} value={passive} onChange={(e) => setPassive(e.target.value)} />
        </div>
        <div className="grid gap-1.5 sm:w-52">
          <Label htmlFor="referral-reward-active">Reached 2 approved hours</Label>
          <Input id="referral-reward-active" type="number" inputMode="decimal" min={0} max={data.max} step={0.01} value={active} onChange={(e) => setActive(e.target.value)} />
        </div>
        <Button onClick={save} disabled={!valid || busy || !changed}>
          {busy ? "Saving..." : "Save"}
        </Button>
      </div>
      {!valid ? <p className="mt-2 text-xs text-muted-foreground">Enter 0 to {data.max} shells with at most 2 decimals.</p> : null}
    </Section>
  )
}

import * as React from "react"
import { toast } from "sonner"
import { Button } from "@/admin/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/admin/components/ui/dialog"
import { Input } from "@/admin/components/ui/input"
import { Label } from "@/admin/components/ui/label"
import { Skeleton } from "@/admin/components/ui/skeleton"
import { Failure, PageHeader, Panel, Section } from "@/admin/components/common"
import { ReferralReward } from "@/admin/components/referral-reward"
import { post, useOwner, useResource, type Rates, type ShopSettings } from "@/admin/lib/api"
import { dateTime } from "@/admin/lib/format"

type Draft = { baseRate: string }

function draftOf(rates: Rates): Draft {
  return { baseRate: String(rates.baseRate) }
}

function rateProblem(value: string, label: string, min: number, max: number) {
  const n = Number(value)
  if (!value.trim() || !Number.isFinite(n)) return `${label} is required`
  if (n < min || n > max) return `${label} must be between ${min} and ${max} shells per hour`
  if (Math.round(n * 100) / 100 !== n) return `${label} can have at most 2 decimals`
  return null
}

export function ShopSettingsPage() {
  const { data, error, reload } = useResource<ShopSettings>("/api/admin/shop-settings")
  const [draft, setDraft] = React.useState<Draft | null>(null)
  const [confirming, setConfirming] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  const owner = useOwner() === true
  React.useEffect(() => {
    if (data) setDraft(draftOf(data.rates))
  }, [data])

  if (error && !data) {
    return (
      <Panel>
        <Failure error={error} onRetry={reload} />
      </Panel>
    )
  }
  if (!data || !draft) {
    return (
      <div className="grid gap-4">
        <Skeleton className="h-10 w-64 bg-muted" />
        <Skeleton className="h-72 bg-muted" />
      </div>
    )
  }

  const { min, max } = data.limits
  const problems = [
    rateProblem(draft.baseRate, "The earn rate", min, max),
  ].filter(Boolean) as string[]
  const unchanged = JSON.stringify(draft) === JSON.stringify(draftOf(data.rates))
  const set = (key: keyof Draft) => (value: string) => setDraft((d) => (d ? { ...d, [key]: value } : d))

  const save = async () => {
    setBusy(true)
    try {
      await post<ShopSettings>("/api/admin/shop-settings", {
        baseRate: Number(draft.baseRate),
      })
      toast.success("Saved the earn rates", { description: "The change is in the activity log." })
      setConfirming(false)
      reload()
    } catch (err) {
      toast.error("Couldn't save", { description: err instanceof Error ? err.message : String(err) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <PageHeader title="Earn rates" description="How many shells a maker earns per approved hour. A project locks in the rate when it ships. For a launch or any other event, create a challenge on the Challenges page: only projects entered in it earn more, and only for hours tracked during it." />
      <div className="grid items-start gap-6 lg:grid-cols-5">
        <Section title="Right now" className="lg:col-span-2">
          <p className="text-3xl font-semibold tracking-tight tabular-nums">{data.current.rate}</p>
          <p className="text-sm text-muted-foreground">shells per approved hour</p>
          <dl className="mt-4 grid gap-2 text-sm">
            <div className="flex justify-between gap-4">
              <dt className="text-muted-foreground">Base rate</dt>
              <dd className="tabular-nums">{data.rates.baseRate}</dd>
            </div>
            {data.rates.updatedAt ? <p className="text-xs text-faint">Last changed {dateTime(data.rates.updatedAt)}.</p> : null}
          </dl>
        </Section>
        {owner ? <Section title="Change earn rates" className="lg:col-span-3">
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault()
              if (!problems.length && !unchanged) setConfirming(true)
            }}
          >
            <div className="grid gap-1.5 sm:max-w-48">
              <Label htmlFor="base-rate">Base rate, shells per approved hour</Label>
              <Input id="base-rate" type="number" inputMode="decimal" min={min} max={max} step={0.01} value={draft.baseRate} onChange={(e) => set("baseRate")(e.target.value)} />
            </div>
            {problems.length ? (
              <ul className="grid gap-0.5 text-xs text-muted-foreground">
                {problems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            ) : null}
            <div className="flex gap-2">
              <Button type="submit" disabled={Boolean(problems.length) || unchanged}>
                Review change
              </Button>
              <Button type="button" variant="ghost" disabled={unchanged} onClick={() => setDraft(draftOf(data.rates))}>
                Reset
              </Button>
            </div>
          </form>
        </Section> : null}
      </div>

      {owner ? <ReferralReward /> : <p className="mt-6 text-sm text-muted-foreground">Only owners can change the earn rates and the referral reward.</p>}

      <Dialog open={confirming} onOpenChange={(open) => !busy && setConfirming(open)}>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>Change the earn rates?</DialogTitle>
            <DialogDescription>
              Base {data.rates.baseRate} becomes {Number(draft.baseRate)} shells per approved hour. Projects already shipped keep the rate they locked in.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirming(false)} disabled={busy}>
              Cancel
            </Button>
            <Button onClick={save} disabled={busy}>
              {busy ? "Saving..." : "Save earn rates"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

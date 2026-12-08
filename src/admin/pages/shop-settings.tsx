import * as React from "react"
import { toast } from "sonner"
import { Button } from "@/admin/components/ui/button"
import { Checkbox } from "@/admin/components/ui/checkbox"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/admin/components/ui/dialog"
import { Input } from "@/admin/components/ui/input"
import { Label } from "@/admin/components/ui/label"
import { Skeleton } from "@/admin/components/ui/skeleton"
import { Failure, PageHeader, Panel, Section } from "@/admin/components/common"
import { ReferralReward } from "@/admin/components/referral-reward"
import { post, useOwner, useResource, type Rates, type ShopSettings } from "@/admin/lib/api"
import { dateTime } from "@/admin/lib/format"

type Draft = { baseRate: string; promo: boolean; promoRate: string; promoStartsAt: string; promoEndsAt: string }

function local(iso: string | null) {
  if (!iso) return ""
  const d = new Date(iso)
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function draftOf(rates: Rates): Draft {
  return {
    baseRate: String(rates.baseRate),
    promo: rates.promoRate !== null,
    promoRate: rates.promoRate !== null ? String(rates.promoRate) : "7",
    promoStartsAt: local(rates.promoStartsAt),
    promoEndsAt: local(rates.promoEndsAt),
  }
}

function rateProblem(value: string, label: string, min: number, max: number) {
  const n = Number(value)
  if (!value.trim() || !Number.isFinite(n)) return `${label} is required`
  if (n < min || n > max) return `${label} must be between ${min} and ${max} shells per hour`
  if (Math.round(n * 100) / 100 !== n) return `${label} can have at most 2 decimals`
  return null
}

function eventState(rates: Rates) {
  if (rates.promoRate === null || !rates.promoStartsAt || !rates.promoEndsAt) return "No event set."
  const now = Date.now()
  const start = new Date(rates.promoStartsAt).getTime()
  const end = new Date(rates.promoEndsAt).getTime()
  const window = `${dateTime(rates.promoStartsAt)} to ${dateTime(rates.promoEndsAt)}`
  if (now < start) return `Scheduled: ${rates.promoRate} shells per hour from ${window}.`
  if (now < end) return `Running now: ${rates.promoRate} shells per hour, ${window}.`
  return `Ended: ${rates.promoRate} shells per hour ran ${window}.`
}

function isoOrNull(local: string) {
  const parsed = new Date(local)
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString()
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
    draft.promo ? rateProblem(draft.promoRate, "The event rate", min, max) : null,
    draft.promo && !draft.promoStartsAt ? "Pick when the event starts" : null,
    draft.promo && !draft.promoEndsAt ? "Pick when the event ends" : null,
    draft.promo && draft.promoStartsAt && draft.promoEndsAt && new Date(draft.promoEndsAt) <= new Date(draft.promoStartsAt) ? "The event has to end after it starts" : null,
  ].filter(Boolean) as string[]
  const unchanged = JSON.stringify(draft) === JSON.stringify(draftOf(data.rates))
  const set = (key: keyof Draft) => (value: string | boolean) => setDraft((d) => (d ? { ...d, [key]: value } : d))

  const save = async () => {
    setBusy(true)
    try {
      await post<ShopSettings>("/api/admin/shop-settings", {
        baseRate: Number(draft.baseRate),
        promoRate: draft.promo ? Number(draft.promoRate) : null,
        promoStartsAt: draft.promo ? new Date(draft.promoStartsAt).toISOString() : null,
        promoEndsAt: draft.promo ? new Date(draft.promoEndsAt).toISOString() : null,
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
      <PageHeader title="Earn rates" description="How many shells a maker earns per approved hour. A project locks in the rate in force when it ships, so a project shipped during an event keeps the event rate even if it is reviewed after the event ends." />
      <div className="grid items-start gap-6 lg:grid-cols-5">
        <Section title="Right now" className="lg:col-span-2">
          <p className="text-3xl font-semibold tracking-tight tabular-nums">{data.current.rate}</p>
          <p className="text-sm text-muted-foreground">shells per approved hour {data.current.promo ? "(event)" : "(base rate)"}</p>
          <dl className="mt-4 grid gap-2 text-sm">
            <div className="flex justify-between gap-4">
              <dt className="text-muted-foreground">Base rate</dt>
              <dd className="tabular-nums">{data.rates.baseRate}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Event</dt>
              <dd className="mt-0.5 text-pretty">{eventState(data.rates)}</dd>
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
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={draft.promo} onCheckedChange={(checked) => set("promo")(checked === true)} />
              Run an event rate for a limited time
            </label>
            {draft.promo ? (
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="grid gap-1.5">
                  <Label htmlFor="promo-rate">Event rate, shells per hour</Label>
                  <Input id="promo-rate" type="number" inputMode="decimal" min={min} max={max} step={0.01} value={draft.promoRate} onChange={(e) => set("promoRate")(e.target.value)} />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="promo-start">Starts</Label>
                  <Input id="promo-start" type="datetime-local" value={draft.promoStartsAt} onChange={(e) => set("promoStartsAt")(e.target.value)} />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="promo-end">Ends</Label>
                  <Input id="promo-end" type="datetime-local" value={draft.promoEndsAt} onChange={(e) => set("promoEndsAt")(e.target.value)} />
                </div>
                <p className="text-xs text-muted-foreground sm:col-span-3">Times are in your timezone ({Intl.DateTimeFormat().resolvedOptions().timeZone}).</p>
              </div>
            ) : null}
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
              Base {data.rates.baseRate} becomes {Number(draft.baseRate)} shells per approved hour
              {draft.promo ? `, event rate ${Number(draft.promoRate)} from ${dateTime(isoOrNull(draft.promoStartsAt))} to ${dateTime(isoOrNull(draft.promoEndsAt))}` : ", with no event"}. Projects already shipped keep the rate they locked in.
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

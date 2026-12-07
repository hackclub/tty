import * as React from "react"
import { toast } from "sonner"
import { Button } from "@/admin/components/ui/button"
import { Checkbox } from "@/admin/components/ui/checkbox"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/admin/components/ui/dialog"
import { Input } from "@/admin/components/ui/input"
import { Label } from "@/admin/components/ui/label"
import { Skeleton } from "@/admin/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/admin/components/ui/table"
import { Failure, PageHeader, Panel, Section } from "@/admin/components/common"
import { ReferralReward } from "@/admin/components/referral-reward"
import { post, useOwner, useResource, type Rates, type ShopSettings } from "@/admin/lib/api"
import { dateTime, dollars, shells } from "@/admin/lib/format"
import { shellsFor } from "@/lib/shells.mjs"

type Draft = { baseRate: string; promo: boolean; promoRate: string; promoStartsAt: string; promoEndsAt: string }

const EXAMPLES = 8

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
  if (n < min || n > max) return `${label} must be between $${min} and $${max}`
  if (Math.round(n * 100) / 100 !== n) return `${label} can have at most 2 decimals`
  return null
}

function promoState(rates: Rates) {
  if (rates.promoRate === null || !rates.promoStartsAt || !rates.promoEndsAt) return "No promo set."
  const now = Date.now()
  const start = new Date(rates.promoStartsAt).getTime()
  const end = new Date(rates.promoEndsAt).getTime()
  const window = `${dateTime(rates.promoStartsAt)} to ${dateTime(rates.promoEndsAt)}`
  if (now < start) return `Scheduled: $${rates.promoRate} per shell from ${window}.`
  if (now < end) return `Running now: $${rates.promoRate} per shell, ${window}.`
  return `Ended: $${rates.promoRate} per shell ran ${window}.`
}

type Example = { slug: string; name: string; valueCents: number; shells: number }

function examples(prizes: ShopSettings["prizes"], rate: number): Example[] {
  if (!Number.isFinite(rate) || rate <= 0) return []
  const all = prizes.map((prize) => ({ ...prize, shells: shellsFor(prize.valueCents, rate) }))
  const step = Math.max(1, Math.floor(all.length / EXAMPLES))
  return all.filter((_, i) => i % step === 0).slice(0, EXAMPLES)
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
    rateProblem(draft.baseRate, "The base rate", min, max),
    draft.promo ? rateProblem(draft.promoRate, "The promo rate", min, max) : null,
    draft.promo && !draft.promoStartsAt ? "Pick when the promo starts" : null,
    draft.promo && !draft.promoEndsAt ? "Pick when the promo ends" : null,
    draft.promo && draft.promoStartsAt && draft.promoEndsAt && new Date(draft.promoEndsAt) <= new Date(draft.promoStartsAt) ? "The promo has to end after it starts" : null,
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
      toast.success("Saved the shop rates", { description: "The change is in the activity log." })
      setConfirming(false)
      reload()
    } catch (err) {
      toast.error("Couldn't save", { description: err instanceof Error ? err.message : String(err) })
    } finally {
      setBusy(false)
    }
  }

  const now = examples(data.prizes, data.current.rate)
  const nextBase = examples(data.prizes, Number(draft.baseRate))
  const nextPromo = draft.promo ? examples(data.prizes, Number(draft.promoRate)) : null

  return (
    <>
      <PageHeader title="Shop settings" description="The rate is how many dollars of prize one shell buys. 1 approved hour is 1 shell, so a higher rate makes prizes cheaper in shells." />
      <div className="grid items-start gap-6 lg:grid-cols-5">
        <Section title="Right now" className="lg:col-span-2">
          <p className="text-3xl font-semibold tracking-tight tabular-nums">${data.current.rate}</p>
          <p className="text-sm text-muted-foreground">per shell {data.current.promo ? "(promo)" : "(base rate)"}</p>
          <dl className="mt-4 grid gap-2 text-sm">
            <div className="flex justify-between gap-4">
              <dt className="text-muted-foreground">Base rate</dt>
              <dd className="tabular-nums">${data.rates.baseRate}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Promo</dt>
              <dd className="mt-0.5 text-pretty">{promoState(data.rates)}</dd>
            </div>
            {data.rates.updatedAt ? <p className="text-xs text-faint">Last changed {dateTime(data.rates.updatedAt)}.</p> : null}
          </dl>
        </Section>
        {owner ? <Section title="Change rates" className="lg:col-span-3">
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault()
              if (!problems.length && !unchanged) setConfirming(true)
            }}
          >
            <div className="grid gap-1.5 sm:max-w-48">
              <Label htmlFor="base-rate">Base rate, $ per shell</Label>
              <Input id="base-rate" type="number" inputMode="decimal" min={min} max={max} step={0.01} value={draft.baseRate} onChange={(e) => set("baseRate")(e.target.value)} />
            </div>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={draft.promo} onCheckedChange={(checked) => set("promo")(checked === true)} />
              Run a promo rate for a limited time
            </label>
            {draft.promo ? (
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="grid gap-1.5">
                  <Label htmlFor="promo-rate">Promo rate, $ per shell</Label>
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

      {owner ? <ReferralReward /> : <p className="mt-6 text-sm text-muted-foreground">Only owners can change the rates and the referral reward.</p>}

      <Dialog open={confirming} onOpenChange={(open) => !busy && setConfirming(open)}>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>Change the shop rates?</DialogTitle>
            <DialogDescription>
              Base ${data.rates.baseRate} becomes ${Number(draft.baseRate)}
              {draft.promo ? `, promo $${Number(draft.promoRate)} from ${dateTime(isoOrNull(draft.promoStartsAt))} to ${dateTime(isoOrNull(draft.promoEndsAt))}` : ", with no promo"}. Orders
              already placed keep the price they were placed at.
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-80 overflow-y-auto rounded-lg border border-border">
            <Table>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="pl-3">Prize</TableHead>
                  <TableHead className="text-right">Now</TableHead>
                  <TableHead className="text-right">New base</TableHead>
                  {nextPromo ? <TableHead className="pr-3 text-right">Promo</TableHead> : null}
                </TableRow>
              </TableHeader>
              <TableBody>
                {now.map((prize, i) => (
                  <TableRow key={prize.slug}>
                    <TableCell className="max-w-[12rem] pl-3">
                      <span className="block truncate">{prize.name}</span>
                      <span className="text-xs text-faint">{dollars(prize.valueCents)}</span>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{shells(prize.shells)}</TableCell>
                    <TableCell className="text-right tabular-nums">{nextBase[i] ? shells(nextBase[i]!.shells) : "-"}</TableCell>
                    {nextPromo ? <TableCell className="pr-3 text-right tabular-nums">{nextPromo[i] ? shells(nextPromo[i]!.shells) : "-"}</TableCell> : null}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirming(false)} disabled={busy}>
              Cancel
            </Button>
            <Button onClick={save} disabled={busy}>
              {busy ? "Saving..." : "Save rates"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

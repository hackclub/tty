import * as React from "react"
import { toast } from "sonner"
import { ArrowDownIcon, ArrowUpIcon, GiftIcon, PlusIcon, UploadIcon } from "lucide-react"
import { Button } from "@/admin/components/ui/button"
import { Checkbox } from "@/admin/components/ui/checkbox"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/admin/components/ui/dialog"
import { Input } from "@/admin/components/ui/input"
import { Label } from "@/admin/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/admin/components/ui/select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/admin/components/ui/table"
import { Textarea } from "@/admin/components/ui/textarea"
import { Empty, Failure, Mono, PageHeader, Panel, RowsSkeleton, SearchBox, StatusBadge, Toolbar } from "@/admin/components/common"
import { post, put, upload, useResource } from "@/admin/lib/api"
import { dollars } from "@/admin/lib/format"

type PerKind = "none" | "dollar" | "month"
type RegionEntry = { available: boolean; priceCents: number | null }
type AdminPrize = {
  slug: string
  name: string
  description: string
  imageUrl: string
  externalUrl: string | null
  category: string
  valueCents: number
  perKind: PerKind
  perDollars: number | null
  maxQuantity: number
  personLimit: number | null
  physical: boolean
  active: boolean
  pinned: boolean
  sortOrder: number
  regions: Record<string, RegionEntry>
}
type PrizeList = { prizes: AdminPrize[]; regions: { code: string; label: string }[]; limits: { maxQuantity: number; personLimit: number } }

type Draft = {
  slug: string
  name: string
  description: string
  imageUrl: string
  externalUrl: string
  category: string
  value: string
  perKind: PerKind
  perDollars: string
  maxQuantity: string
  personLimit: string
  physical: boolean
  active: boolean
  pinned: boolean
  regions: Record<string, { available: boolean; price: string }>
}

const CATEGORIES = ["game", "digital", "merch", "hardware"]
const PER_LABEL: Record<PerKind, string> = { none: "Single item", dollar: "Per dollar amount", month: "Per month" }

const cents = (value: string) => Math.round(Number(value) * 100)
const toDollars = (value: number) => String(value / 100)

function draftOf(prize: AdminPrize | null, regions: PrizeList["regions"]): Draft {
  return {
    slug: prize?.slug ?? "",
    name: prize?.name ?? "",
    description: prize?.description ?? "",
    imageUrl: prize?.imageUrl ?? "",
    externalUrl: prize?.externalUrl ?? "",
    category: prize?.category ?? "digital",
    value: prize ? toDollars(prize.valueCents) : "",
    perKind: prize?.perKind ?? "none",
    perDollars: prize?.perDollars ? String(prize.perDollars) : "",
    maxQuantity: String(prize?.maxQuantity ?? 1),
    personLimit: prize?.personLimit ? String(prize.personLimit) : "",
    physical: prize?.physical ?? false,
    active: prize?.active ?? true,
    pinned: prize?.pinned ?? false,
    regions: Object.fromEntries(
      regions.map(({ code }) => {
        const entry = prize?.regions[code]
        return [code, { available: entry?.available ?? true, price: entry?.priceCents ? toDollars(entry.priceCents) : "" }]
      }),
    ),
  }
}

function problemsOf(draft: Draft, creating: boolean) {
  const out: string[] = []
  if (!draft.name.trim()) out.push("Name is required")
  if (creating && draft.slug && !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(draft.slug)) out.push("The slug can only use lowercase letters, digits and dashes")
  if (!draft.imageUrl.trim()) out.push("Image URL is required")
  if (!draft.category.trim()) out.push("Category is required")
  const value = Number(draft.value)
  if (!draft.value.trim() || !Number.isFinite(value) || cents(draft.value) < 1) out.push("Value must be a dollar amount above 0")
  if (draft.perKind === "dollar" && !(Number(draft.perDollars) >= 1)) out.push("Dollars per unit is required")
  const max = Number(draft.maxQuantity)
  if (!Number.isInteger(max) || max < 1 || max > 100) out.push("Max quantity must be 1 to 100")
  if (draft.personLimit.trim() && !(Number.isInteger(Number(draft.personLimit)) && Number(draft.personLimit) >= 1)) out.push("Per-person limit must be a whole number, or empty for none")
  for (const [code, entry] of Object.entries(draft.regions)) {
    if (entry.price.trim() && !(cents(entry.price) >= 1)) out.push(`The ${code.toUpperCase()} price must be above 0, or empty for the base price`)
  }
  return out
}

function body(draft: Draft) {
  return {
    name: draft.name.trim(),
    description: draft.description.trim(),
    imageUrl: draft.imageUrl.trim(),
    externalUrl: draft.externalUrl.trim() || null,
    category: draft.category.trim().toLowerCase(),
    valueCents: cents(draft.value),
    perKind: draft.perKind,
    perDollars: draft.perKind === "dollar" ? Number(draft.perDollars) : null,
    maxQuantity: Number(draft.maxQuantity),
    personLimit: draft.personLimit.trim() ? Number(draft.personLimit) : null,
    physical: draft.physical,
    active: draft.active,
    pinned: draft.pinned,
  }
}

function regionBody(draft: Draft) {
  return Object.fromEntries(Object.entries(draft.regions).map(([code, e]) => [code, { available: e.available, priceCents: e.price.trim() ? cents(e.price) : null }]))
}

function unitText(prize: AdminPrize) {
  if (prize.perKind === "month") return "per month"
  return prize.perKind === "dollar" ? `per $${prize.perDollars}` : "each"
}

function PrizeDialog({ prize, regions, open, onClose, onSaved }: { prize: AdminPrize | null; regions: PrizeList["regions"]; open: boolean; onClose: () => void; onSaved: () => void }) {
  const creating = !prize
  const [draft, setDraft] = React.useState<Draft>(() => draftOf(prize, regions))
  const [busy, setBusy] = React.useState(false)
  const [uploading, setUploading] = React.useState(false)
  const fileInput = React.useRef<HTMLInputElement>(null)
  React.useEffect(() => {
    if (open) setDraft(draftOf(prize, regions))
  }, [open, prize, regions])

  const problems = problemsOf(draft, creating)
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => ({ ...d, [key]: value }))
  const setRegion = (code: string, patch: Partial<Draft["regions"][string]>) => setDraft((d) => ({ ...d, regions: { ...d.regions, [code]: { ...d.regions[code]!, ...patch } } }))

  const pickImage = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ""
    if (!file) return
    if (!["image/png", "image/jpeg", "image/webp", "image/gif"].includes(file.type)) return toast.error("Couldn't upload", { description: "Pick a png, jpeg, webp or gif image." })
    if (file.size > 5 * 1024 * 1024) return toast.error("Couldn't upload", { description: "The image is over 5 MB." })
    setUploading(true)
    try {
      const { url } = await upload<{ url: string }>("/api/admin/prizes/image", file)
      set("imageUrl", url)
      toast.success("Uploaded the image", { description: "It's on the Hack Club CDN. Save the prize to use it." })
    } catch (err) {
      toast.error("Couldn't upload", { description: err instanceof Error ? err.message : String(err) })
    } finally {
      setUploading(false)
    }
  }

  const save = async () => {
    setBusy(true)
    try {
      if (creating) {
        const created = await post<{ prize: AdminPrize }>("/api/admin/prizes", { ...body(draft), ...(draft.slug ? { slug: draft.slug } : {}) })
        const touched = Object.values(draft.regions).some((r) => !r.available || r.price.trim())
        if (touched) await put(`/api/admin/prizes/regions?slug=${encodeURIComponent(created.prize.slug)}`, { regions: regionBody(draft) })
      } else {
        await put(`/api/admin/prizes?slug=${encodeURIComponent(prize.slug)}`, body(draft))
        await put(`/api/admin/prizes/regions?slug=${encodeURIComponent(prize.slug)}`, { regions: regionBody(draft) })
      }
      toast.success(creating ? "Created the prize" : "Saved the prize", { description: "The change is in the activity log." })
      onSaved()
      onClose()
    } catch (err) {
      toast.error("Couldn't save", { description: err instanceof Error ? err.message : String(err) })
    } finally {
      setBusy(false)
    }
  }

  const base = Number(draft.value)
  return (
    <Dialog open={open} onOpenChange={(next) => !busy && !next && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{creating ? "New prize" : `Edit ${prize.name}`}</DialogTitle>
          <DialogDescription>Prices are the prize's dollar value. Shells are worked out from the current rate when someone orders.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-5">
          <div className="grid gap-4 sm:grid-cols-[1fr_9rem]">
            <div className="grid gap-4">
              <div className="grid gap-1.5">
                <Label htmlFor="prize-name">Name</Label>
                <Input id="prize-name" value={draft.name} onChange={(e) => set("name", e.target.value)} maxLength={80} />
              </div>
              {creating ? (
                <div className="grid gap-1.5">
                  <Label htmlFor="prize-slug">Slug</Label>
                  <Input id="prize-slug" value={draft.slug} onChange={(e) => set("slug", e.target.value)} placeholder="made from the name when empty" className="font-mono" />
                </div>
              ) : (
                <Mono>{prize.slug}</Mono>
              )}
              <div className="grid gap-1.5">
                <Label htmlFor="prize-image">Image URL</Label>
                <div className="flex gap-2">
                  <Input id="prize-image" value={draft.imageUrl} onChange={(e) => set("imageUrl", e.target.value)} placeholder="https://cdn.hackclub.com/... or upload" />
                  <Button type="button" variant="outline" disabled={uploading} onClick={() => fileInput.current?.click()}>
                    <UploadIcon aria-hidden="true" />
                    {uploading ? "Uploading..." : "Upload image"}
                  </Button>
                  <input ref={fileInput} type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="hidden" onChange={pickImage} />
                </div>
              </div>
            </div>
            <div className="flex aspect-square items-center justify-center overflow-hidden rounded-lg border border-border bg-field">
              {draft.imageUrl.trim() ? <img src={draft.imageUrl.trim()} alt="" className="size-full object-contain" /> : <GiftIcon className="size-6 text-faint" aria-hidden="true" />}
            </div>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="prize-description">Description</Label>
            <Textarea id="prize-description" value={draft.description} onChange={(e) => set("description", e.target.value)} maxLength={500} rows={2} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="prize-link">Link</Label>
            <Input id="prize-link" value={draft.externalUrl} onChange={(e) => set("externalUrl", e.target.value)} placeholder="https://... (optional)" />
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="grid gap-1.5">
              <Label htmlFor="prize-category">Category</Label>
              <Input id="prize-category" list="prize-categories" value={draft.category} onChange={(e) => set("category", e.target.value)} />
              <datalist id="prize-categories">
                {CATEGORIES.map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="prize-value">Base value, $ {draft.perKind === "none" ? "" : "per unit"}</Label>
              <Input id="prize-value" type="number" inputMode="decimal" min={0.01} step={0.01} value={draft.value} onChange={(e) => set("value", e.target.value)} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="prize-per">Unit</Label>
              <Select value={draft.perKind} onValueChange={(v) => set("perKind", v as PerKind)}>
                <SelectTrigger id="prize-per" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(Object.keys(PER_LABEL) as PerKind[]).map((k) => (
                    <SelectItem key={k} value={k}>
                      {PER_LABEL[k]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {draft.perKind === "dollar" ? (
              <div className="grid gap-1.5">
                <Label htmlFor="prize-per-dollars">Dollars in one unit</Label>
                <Input id="prize-per-dollars" type="number" min={1} step={1} value={draft.perDollars} onChange={(e) => set("perDollars", e.target.value)} />
              </div>
            ) : null}
            <div className="grid gap-1.5">
              <Label htmlFor="prize-max">Max quantity per order</Label>
              <Input id="prize-max" type="number" min={1} max={100} step={1} value={draft.maxQuantity} onChange={(e) => set("maxQuantity", e.target.value)} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="prize-limit">Per-person limit</Label>
              <Input id="prize-limit" type="number" min={1} step={1} value={draft.personLimit} onChange={(e) => set("personLimit", e.target.value)} placeholder="no limit" />
            </div>
          </div>
          <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
            <label className="flex items-center gap-2">
              <Checkbox checked={draft.physical} onCheckedChange={(c) => set("physical", c === true)} />
              Physical, needs a shipping country
            </label>
            <label className="flex items-center gap-2">
              <Checkbox checked={draft.active} onCheckedChange={(c) => set("active", c === true)} />
              Shown in the shop
            </label>
            <label className="flex items-center gap-2">
              <Checkbox checked={draft.pinned} onCheckedChange={(c) => set("pinned", c === true)} />
              Pinned, listed first (makers don't see this)
            </label>
          </div>
          <div>
            <h3 className="mb-2 text-sm font-medium">Regions</h3>
            <div className="rounded-lg border border-border">
              <Table>
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="pl-3">Region</TableHead>
                    <TableHead>Available</TableHead>
                    <TableHead>Price override, $</TableHead>
                    <TableHead className="pr-3 text-right">Charged value</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {regions.map((region) => {
                    const entry = draft.regions[region.code]!
                    const override = entry.price.trim() ? cents(entry.price) : null
                    return (
                      <TableRow key={region.code}>
                        <TableCell className="pl-3">
                          {region.label} <span className="text-xs text-faint">{region.code.toUpperCase()}</span>
                        </TableCell>
                        <TableCell>
                          <Checkbox checked={entry.available} onCheckedChange={(c) => setRegion(region.code, { available: c === true })} aria-label={`Available in ${region.label}`} />
                        </TableCell>
                        <TableCell>
                          <Input
                            type="number"
                            inputMode="decimal"
                            min={0.01}
                            step={0.01}
                            value={entry.price}
                            disabled={!entry.available}
                            onChange={(e) => setRegion(region.code, { price: e.target.value })}
                            placeholder="base price"
                            aria-label={`Price override for ${region.label}`}
                            className="h-8 w-32"
                          />
                        </TableCell>
                        <TableCell className="pr-3 text-right tabular-nums">
                          {!entry.available ? <span className="text-faint">not offered</span> : override ? dollars(override) : Number.isFinite(base) && base > 0 ? <span className="text-muted-foreground">{dollars(cents(draft.value))}</span> : "-"}
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            </div>
            <p className="mt-2 text-xs text-muted-foreground">Makers are matched to a region by the country in their Hack Club address. Anyone with no known country sees base prices and can't order physical prizes.</p>
          </div>
          {problems.length ? (
            <ul className="grid gap-0.5 text-xs text-muted-foreground">
              {problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={save} disabled={busy || Boolean(problems.length)}>
            {busy ? "Saving..." : creating ? "Create prize" : "Save changes"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function PrizesPage() {
  const { data, error, reload } = useResource<PrizeList>("/api/admin/prizes")
  const [q, setQ] = React.useState("")
  const [showArchived, setShowArchived] = React.useState(true)
  const [editing, setEditing] = React.useState<AdminPrize | "new" | null>(null)
  const [busySlug, setBusySlug] = React.useState<string | null>(null)

  const all = data?.prizes ?? []
  const needle = q.toLowerCase()
  const shown = all.filter((p) => (showArchived || p.active) && (!needle || `${p.name} ${p.slug} ${p.category}`.toLowerCase().includes(needle)))

  const run = async (slug: string, action: () => Promise<unknown>, done: string) => {
    setBusySlug(slug)
    try {
      await action()
      toast.success(done)
      reload()
    } catch (err) {
      toast.error("Couldn't save", { description: err instanceof Error ? err.message : String(err) })
    } finally {
      setBusySlug(null)
    }
  }

  const move = (slug: string, by: -1 | 1) => {
    const slugs = all.map((p) => p.slug)
    const from = slugs.indexOf(slug)
    const to = from + by
    if (from < 0 || to < 0 || to >= slugs.length) return
    slugs.splice(to, 0, slugs.splice(from, 1)[0]!)
    void run(slug, () => post("/api/admin/prizes/reorder", { slugs }), "Moved")
  }

  const toggle = (prize: AdminPrize) =>
    run(prize.slug, () => post(`/api/admin/prizes/archive?slug=${encodeURIComponent(prize.slug)}`, { archived: prize.active }), prize.active ? "Archived" : "Restored")

  return (
    <>
      <PageHeader
        title="Prizes"
        description="What the shop sells. Archived prizes disappear from the shop but old orders keep working. There is no stock tracking."
        actions={
          <Button onClick={() => setEditing("new")}>
            <PlusIcon aria-hidden="true" /> New prize
          </Button>
        }
      />
      <Toolbar>
        <SearchBox value={q} onChange={setQ} placeholder="Search prizes" />
        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          <Checkbox checked={showArchived} onCheckedChange={(c) => setShowArchived(c === true)} />
          Show archived
        </label>
      </Toolbar>
      <Panel>
        {error && !data ? (
          <Failure error={error} onRetry={reload} />
        ) : !data ? (
          <RowsSkeleton columns={6} />
        ) : !shown.length ? (
          <Empty title={all.length ? "No prizes match" : "No prizes yet"} icon={GiftIcon} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead>Prize</TableHead>
                <TableHead className="hidden md:table-cell">Category</TableHead>
                <TableHead className="text-right">Value</TableHead>
                <TableHead className="hidden lg:table-cell">Limits</TableHead>
                <TableHead className="hidden lg:table-cell">Regions</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map((prize) => {
                const off = data.regions.filter((r) => prize.regions[r.code] && !prize.regions[r.code]!.available).length
                const priced = data.regions.filter((r) => prize.regions[r.code]?.priceCents).length
                return (
                  <TableRow key={prize.slug} className={prize.active ? undefined : "text-muted-foreground"}>
                    <TableCell className="whitespace-normal">
                      <span className="flex items-center gap-3">
                        <img src={prize.imageUrl} alt="" loading="lazy" className="size-10 shrink-0 rounded-md border border-border bg-field object-contain" />
                        <span className="min-w-0">
                          <button type="button" onClick={() => setEditing(prize)} className="block truncate text-left font-medium text-foreground underline-offset-4 hover:underline">
                            {prize.name}
                          </button>
                          <Mono className="text-[11.5px] text-faint">{prize.slug}</Mono>
                        </span>
                      </span>
                    </TableCell>
                    <TableCell className="hidden capitalize md:table-cell">
                      {prize.category}
                      {prize.physical ? <span className="ml-1 text-xs text-faint">ships</span> : null}
                      {prize.pinned ? <span className="ml-1 text-xs text-faint">pinned</span> : null}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {dollars(prize.valueCents)} <span className="text-xs text-faint">{unitText(prize)}</span>
                    </TableCell>
                    <TableCell className="hidden text-sm lg:table-cell">
                      up to {prize.maxQuantity}
                      {prize.personLimit ? `, ${prize.personLimit} per person` : ""}
                    </TableCell>
                    <TableCell className="hidden text-sm lg:table-cell">
                      {off || priced ? [off ? `${off} off` : "", priced ? `${priced} priced` : ""].filter(Boolean).join(", ") : <span className="text-faint">base everywhere</span>}
                    </TableCell>
                    <TableCell>
                      <StatusBadge status={prize.active ? "active" : "archived"} />
                    </TableCell>
                    <TableCell className="text-right whitespace-nowrap">
                      <Button variant="ghost" size="icon" aria-label={`Move ${prize.name} up`} disabled={busySlug !== null || Boolean(q) || !showArchived} onClick={() => move(prize.slug, -1)}>
                        <ArrowUpIcon aria-hidden="true" />
                      </Button>
                      <Button variant="ghost" size="icon" aria-label={`Move ${prize.name} down`} disabled={busySlug !== null || Boolean(q) || !showArchived} onClick={() => move(prize.slug, 1)}>
                        <ArrowDownIcon aria-hidden="true" />
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => setEditing(prize)}>
                        Edit
                      </Button>
                      <Button variant="ghost" size="sm" disabled={busySlug === prize.slug} onClick={() => void toggle(prize)}>
                        {prize.active ? "Archive" : "Restore"}
                      </Button>
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        )}
      </Panel>
      {data ? <PrizeDialog prize={editing && editing !== "new" ? editing : null} regions={data.regions} open={editing !== null} onClose={() => setEditing(null)} onSaved={reload} /> : null}
    </>
  )
}

import * as React from "react"
import { toast } from "sonner"
import { CopyIcon, EyeIcon, UserRoundXIcon } from "lucide-react"
import { Button } from "@/admin/components/ui/button"
import { Section } from "@/admin/components/common"
import { get, type Identity } from "@/admin/lib/api"
import { date } from "@/admin/lib/format"

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-0.5 py-2 sm:grid-cols-[8rem_1fr] sm:gap-4">
      <dt className="text-xs text-muted-foreground sm:text-sm">{label}</dt>
      <dd className="min-w-0 text-sm break-words">{children}</dd>
    </div>
  )
}

const missingText = <span className="text-faint">not on file</span>

function copy(text: string, what: string) {
  navigator.clipboard.writeText(text).then(
    () => toast.success(`Copied the ${what}`),
    () => toast.error(`Couldn't copy the ${what}`),
  )
}

export function FulfilmentPanel({ order, slackId, title = "Shipping details" }: { order?: string; slackId?: string; title?: string }) {
  const [data, setData] = React.useState<Identity | null>(null)
  const [busy, setBusy] = React.useState(false)
  const query = order ? `order=${encodeURIComponent(order)}` : `slackId=${encodeURIComponent(slackId ?? "")}`
  React.useEffect(() => setData(null), [query])

  async function show() {
    setBusy(true)
    try {
      setData(await get<Identity>(`/api/admin/fulfilment?${query}`))
    } catch (err) {
      toast.error("Couldn't load the shipping details", { description: err instanceof Error ? err.message : String(err) })
    } finally {
      setBusy(false)
    }
  }

  if (!data) {
    return (
      <Section title={title} description="Name, email, phone and address from their Hack Club Auth profile. Opening them is recorded in the activity log with your name.">
        <Button variant="outline" size="sm" onClick={show} disabled={busy}>
          <EyeIcon data-icon="inline-start" />
          {busy ? "Loading..." : "Show shipping details"}
        </Button>
      </Section>
    )
  }
  const identity = data.identity
  if (!identity) {
    return (
      <Section title={title}>
        <div className="flex gap-3">
          <UserRoundXIcon className="mt-0.5 size-4 flex-none text-warn" aria-hidden="true" />
          <div className="text-sm">
            <p className="font-medium">Missing, the user must log in again</p>
            <p className="mt-1 text-muted-foreground text-pretty">
              tty has no name, email or address for them yet. They get them to tty by logging out and logging in again with Hack Club Auth, after adding them at auth.hackclub.com.
            </p>
          </div>
        </div>
      </Section>
    )
  }
  const legal = [identity.legalFirstName, identity.legalLastName].filter(Boolean).join(" ")
  const name = [identity.firstName, identity.lastName].filter(Boolean).join(" ")
  const address = [identity.addressLine1, identity.addressLine2, [identity.city, identity.state, identity.postalCode].filter(Boolean).join(", "), identity.country].filter(Boolean)
  return (
    <Section
      title={title}
      description="From their Hack Club Auth profile, not a confirmed shipping address for this order. This view was recorded in the activity log."
      actions={
        <>
          {address.length ? (
            <Button variant="outline" size="xs" onClick={() => copy([legal || name, ...address].join("\n"), "address")}>
              <CopyIcon data-icon="inline-start" />
              Copy address
            </Button>
          ) : null}
          <Button variant="ghost" size="xs" onClick={() => setData(null)}>
            Hide
          </Button>
        </>
      }
    >
      {data.missing.length ? (
        <p className="mb-2 rounded-lg bg-warn/10 px-3 py-2 text-sm text-warn">
          Incomplete: no {data.missing.join(", ")}. The user has to add it at auth.hackclub.com and log in again.
        </p>
      ) : null}
      <dl className="divide-y divide-border">
        <Row label="Name">{name || missingText}</Row>
        {legal && legal !== name ? <Row label="Legal name">{legal}</Row> : null}
        <Row label="Email">
          {identity.email ? (
            <a href={`mailto:${identity.email}`} className="underline-offset-4 hover:underline">
              {identity.email}
            </a>
          ) : (
            missingText
          )}
        </Row>
        <Row label="Phone">{identity.phone || missingText}</Row>
        <Row label="Address">{address.length ? <span className="whitespace-pre-line">{address.join("\n")}</span> : missingText}</Row>
        <Row label="Age">{identity.ageYears !== null ? `${identity.ageYears} years old` : missingText}</Row>
        <Row label="Verification">{identity.verificationStatus || "unknown"}</Row>
      </dl>
      {identity.updatedAt ? <p className="mt-2 text-xs text-faint">Last updated from Hack Club Auth {date(identity.updatedAt)}.</p> : null}
    </Section>
  )
}

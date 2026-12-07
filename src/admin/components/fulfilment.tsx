import * as React from "react"
import { toast } from "sonner"
import { CopyIcon, UserRoundXIcon } from "lucide-react"
import { Button } from "@/admin/components/ui/button"
import { Section } from "@/admin/components/common"
import type { Identity } from "@/admin/lib/api"
import { date } from "@/admin/lib/format"

function age(birthday: string) {
  const born = new Date(`${birthday}T00:00:00Z`)
  if (Number.isNaN(born.getTime())) return null
  const now = new Date()
  let years = now.getUTCFullYear() - born.getUTCFullYear()
  if (now.getUTCMonth() < born.getUTCMonth() || (now.getUTCMonth() === born.getUTCMonth() && now.getUTCDate() < born.getUTCDate())) years--
  return years
}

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

export function FulfilmentPanel({ data, title = "Fulfilment details" }: { data: Identity | undefined; title?: string }) {
  if (!data) return null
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
  const years = identity.birthday ? age(identity.birthday) : null
  return (
    <Section
      title={title}
      description="From their Hack Club Auth profile, not a confirmed shipping address for this order."
      actions={
        address.length ? (
          <Button variant="outline" size="xs" onClick={() => copy([legal || name, ...address].join("\n"), "address")}>
            <CopyIcon data-icon="inline-start" />
            Copy address
          </Button>
        ) : null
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
        <Row label="Birthday">{identity.birthday ? `${date(`${identity.birthday}T12:00:00Z`)}${years !== null ? `, ${years} years old` : ""}` : missingText}</Row>
        <Row label="Verification">
          {identity.verificationStatus || "unknown"}
          {identity.yswsEligible === false ? <span className="text-bad">, not YSWS eligible</span> : null}
        </Row>
      </dl>
      {identity.updatedAt ? <p className="mt-2 text-xs text-faint">Last updated from Hack Club Auth {date(identity.updatedAt)}.</p> : null}
    </Section>
  )
}

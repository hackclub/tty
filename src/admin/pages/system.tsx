import { cn } from "cn"
import { RotateCwIcon } from "lucide-react"
import { Badge } from "@/admin/components/ui/badge"
import { Button } from "@/admin/components/ui/button"
import { Failure, Mono, PageHeader, Panel, RowsSkeleton } from "@/admin/components/common"
import { useResource } from "@/admin/lib/api"

type EnvVariable = { name: string; state: "set" | "missing" | "invalid" | "unset"; optional: boolean; security: boolean; breaks: string; problem: string }
type SystemReport = { features: { name: string; variables: EnvVariable[] }[]; database: { ok: boolean; detail: string } | null; security: string[] }

const STATE = {
  set: ["set", "border-ok/40 bg-ok/10 text-ok"],
  unset: ["not set, optional", "border-border text-muted-foreground"],
  missing: ["missing", "border-bad/40 bg-bad/10 text-bad"],
  invalid: ["invalid", "border-bad/40 bg-bad/10 text-bad"],
} as const

export function SystemPage() {
  const { data, error, loading, reload } = useResource<SystemReport>("/api/admin/system")
  return (
    <>
      <PageHeader
        title="System"
        description="Which settings this server has, by feature. Names and states only, values are never shown."
        actions={
          <Button variant="outline" size="sm" onClick={reload} disabled={loading}>
            <RotateCwIcon data-icon="inline-start" className={cn(loading && "animate-spin")} />
            Check again
          </Button>
        }
      />
      {error && !data ? (
        <Panel>
          <Failure error={error} onRetry={reload} />
        </Panel>
      ) : !data ? (
        <Panel>
          <RowsSkeleton columns={3} />
        </Panel>
      ) : (
        <div className="grid gap-6">
          {data.security.length ? (
            <div className="rounded-xl border border-bad/30 bg-bad/10 px-4 py-3 text-sm text-bad">
              <p className="font-medium">Security problems</p>
              <ul className="mt-1 list-disc pl-5">
                {data.security.map((problem) => (
                  <li key={problem}>{problem}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {data.features.map((feature) => (
            <section key={feature.name}>
              <h2 className="mb-2 flex items-center gap-2 text-base font-semibold">
                {feature.name}
                {feature.name === "Database" && data.database ? (
                  <span className={cn("text-sm font-normal", data.database.ok ? "text-ok" : "text-bad")}>connection: {data.database.detail}</span>
                ) : null}
              </h2>
              <Panel>
                <ul className="divide-y divide-border">
                  {feature.variables.map((v) => (
                    <li key={v.name} className="flex flex-col gap-1 px-4 py-2.5 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
                      <div className="min-w-0">
                        <Mono className="text-foreground">{v.name}</Mono>
                        {v.state === "invalid" ? <p className="text-xs text-bad">{v.problem}</p> : null}
                        {v.state === "missing" || v.state === "invalid" ? <p className="text-xs text-muted-foreground text-pretty">If not fixed: {v.breaks}</p> : null}
                      </div>
                      <Badge variant="outline" className={cn("flex-none self-start", STATE[v.state][1])}>
                        {STATE[v.state][0]}
                      </Badge>
                    </li>
                  ))}
                </ul>
              </Panel>
            </section>
          ))}
        </div>
      )}
    </>
  )
}

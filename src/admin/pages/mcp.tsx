import * as React from "react"
import { toast } from "sonner"
import { KeyRoundIcon } from "lucide-react"
import { Badge } from "@/admin/components/ui/badge"
import { Button } from "@/admin/components/ui/button"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/admin/components/ui/alert-dialog"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/admin/components/ui/dialog"
import { Input } from "@/admin/components/ui/input"
import { Label } from "@/admin/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/admin/components/ui/select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/admin/components/ui/table"
import { Empty, Failure, Mono, PageHeader, Panel, RowsSkeleton, Section } from "@/admin/components/common"
import { post, useResource } from "@/admin/lib/api"
import { ago, date } from "@/admin/lib/format"

type Token = {
  id: string
  kind: "oauth" | "personal"
  name: string
  display: string
  slackId: string
  userName: string | null
  scopes: string[]
  expiresAt: string
  revokedAt: string | null
  lastUsedAt: string | null
  active: boolean
}
type Created = { token: string; record: Token }

type Access = "write" | "read" | "sensitive"
const ACCESS: Record<Access, string[]> = { write: ["tty:read", "tty:write"], read: ["tty:read"], sensitive: ["tty:read", "tty:write", "tty:sensitive"] }
const DAYS = ["7", "30", "90", "365"]
const SENSITIVE_DAYS = ["1", "3", "7"]

function copy(text: string, what: string) {
  navigator.clipboard.writeText(text).then(
    () => toast.success(`${what} copied`),
    () => toast.error("Couldn't copy"),
  )
}

function CopyLine({ text, what }: { text: string; what: string }) {
  return (
    <div className="flex items-start gap-2 rounded-md border bg-muted/30 p-2.5">
      <Mono className="min-w-0 flex-1 break-all text-[12px] text-foreground">{text}</Mono>
      <Button type="button" variant="outline" size="sm" className="h-7 shrink-0 px-2.5 text-xs" onClick={() => copy(text, what)}>
        Copy
      </Button>
    </div>
  )
}

function ConnectSteps({ endpoint }: { endpoint: string }) {
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <div className="grid content-start gap-2.5">
        <h3 className="text-sm font-medium">claude.ai connector</h3>
        <ol className="list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
          <li>
            Open{" "}
            <a href="https://claude.ai/settings/connectors" target="_blank" rel="noreferrer" className="text-foreground underline underline-offset-4">
              Settings, Connectors
            </a>{" "}
            in claude.ai and choose Add custom connector.
          </li>
          <li>Name it tty and paste this URL:</li>
        </ol>
        <CopyLine text={endpoint} what="URL" />
        <ol start={3} className="list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
          <li>Press Connect, log in with Hack Club and approve. Access is read only unless you tick more on the approval page.</li>
        </ol>
      </div>
      <div className="grid content-start gap-2.5">
        <h3 className="text-sm font-medium">Claude Code</h3>
        <p className="text-sm text-muted-foreground">Add the server, then run /mcp in Claude Code, pick tty and log in with Hack Club.</p>
        <CopyLine text={`claude mcp add --scope user --transport http tty ${endpoint}`} what="Command" />
        <p className="text-sm text-muted-foreground">For scripts or machines without a browser, create a personal token below and use the command it shows.</p>
      </div>
    </div>
  )
}

export function McpPage() {
  const { data, error, reload } = useResource<{ tokens: Token[] }>("/api/mcp/tokens?all=1")
  const [name, setName] = React.useState("")
  const [access, setAccess] = React.useState<Access>("read")
  const [days, setDays] = React.useState("30")
  const [busy, setBusy] = React.useState(false)
  const [created, setCreated] = React.useState<Created | null>(null)
  const [revoking, setRevoking] = React.useState<Token | null>(null)
  const me = useResource<{ role: string }>("/api/admin/me")
  const isAdmin = me.data?.role === "admin"
  const sensitive = access === "sensitive"
  const dayOptions = sensitive ? SENSITIVE_DAYS : DAYS
  const endpoint = `${location.origin}/mcp`

  const create = async () => {
    setBusy(true)
    try {
      setCreated(await post<Created>("/api/mcp/tokens", { name: name.trim(), scopes: ACCESS[access], days: Number(days) }))
      setName("")
      reload()
    } catch (err) {
      toast.error("Couldn't create the token", { description: err instanceof Error ? err.message : String(err) })
    } finally {
      setBusy(false)
    }
  }

  const revoke = async () => {
    if (!revoking) return
    setBusy(true)
    try {
      await post("/api/mcp/tokens/revoke", { id: revoking.id })
      toast.success("Token revoked", { description: "It stops working immediately." })
      setRevoking(null)
      reload()
    } catch (err) {
      toast.error("Couldn't revoke the token", { description: err instanceof Error ? err.message : String(err) })
    } finally {
      setBusy(false)
    }
  }

  const tokens = data?.tokens ?? null

  return (
    <>
      <PageHeader
        title="MCP"
        description={
          <>
            Connect Claude to tty at <Mono>{endpoint}</Mono>. Connections act with your role and every tool call is in the activity log.
          </>
        }
      />
      <Section title="Connect" className="mb-6">
        <ConnectSteps endpoint={endpoint} />
      </Section>
      <Section title="Create a personal token" className="mb-6">
        <form
          className="flex flex-col gap-3 sm:flex-row sm:items-end"
          onSubmit={(event) => {
            event.preventDefault()
            if (name.trim()) create()
          }}
        >
          <div className="grid flex-1 gap-1.5">
            <Label htmlFor="mcp-name">Name</Label>
            <Input id="mcp-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Claude Code on my laptop" maxLength={60} autoComplete="off" />
          </div>
          <div className="grid gap-1.5 sm:w-44">
            <Label htmlFor="mcp-access">Access</Label>
            <Select
              value={access}
              onValueChange={(v) => {
                setAccess(v as Access)
                if (v === "sensitive" && Number(days) > 7) setDays("7")
              }}
            >
              <SelectTrigger id="mcp-access" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="read">Read only</SelectItem>
                <SelectItem value="write">Read and change</SelectItem>
                {isAdmin ? <SelectItem value="sensitive">Read, change and sensitive (7 days at most)</SelectItem> : null}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5 sm:w-36">
            <Label htmlFor="mcp-days">Expires in</Label>
            <Select value={days} onValueChange={setDays}>
              <SelectTrigger id="mcp-days" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {dayOptions.map((d) => (
                  <SelectItem key={d} value={d}>
                    {d} days
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Button type="submit" disabled={!name.trim() || busy}>
            Create
          </Button>
        </form>
      </Section>

      <Panel>
        {error && !tokens ? (
          <Failure error={error} onRetry={reload} />
        ) : !tokens ? (
          <RowsSkeleton columns={4} />
        ) : !tokens.length ? (
          <Empty title="No tokens or connections yet" icon={KeyRoundIcon}>
            Create a token above or connect from claude.ai.
          </Empty>
        ) : (
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead>Name</TableHead>
                <TableHead>Owner</TableHead>
                <TableHead className="hidden md:table-cell">Access</TableHead>
                <TableHead className="hidden md:table-cell">Last used</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {tokens.map((t) => (
                <TableRow key={t.id}>
                  <TableCell className="whitespace-normal">
                    <span className="block font-medium">{t.name}</span>
                    <Mono className="text-[11.5px] text-faint">{t.display}</Mono>
                  </TableCell>
                  <TableCell className="whitespace-normal">
                    <span className="block">{t.userName ?? t.slackId}</span>
                    <Mono className="text-[11.5px] text-faint">{t.slackId}</Mono>
                  </TableCell>
                  <TableCell className="hidden text-muted-foreground md:table-cell">{t.scopes.includes("tty:sensitive") ? "Read, change and sensitive" : t.scopes.includes("tty:write") ? "Read and change" : "Read only"}</TableCell>
                  <TableCell className="hidden text-muted-foreground md:table-cell">{t.lastUsedAt ? ago(t.lastUsedAt) : "never"}</TableCell>
                  <TableCell>
                    <Badge variant="outline" className="h-5 rounded-full px-2 text-[11px]">
                      {t.revokedAt ? "revoked" : t.active ? `expires ${date(t.expiresAt)}` : "expired"}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right">
                    {t.active ? (
                      <Button variant="ghost" size="sm" onClick={() => setRevoking(t)}>
                        Revoke
                      </Button>
                    ) : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Panel>

      <Dialog open={Boolean(created)} onOpenChange={(open) => !open && setCreated(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Copy your token now</DialogTitle>
            <DialogDescription>It is shown once and can't be recovered. Revoke it here if it leaks.</DialogDescription>
          </DialogHeader>
          <CopyLine text={created?.token ?? ""} what="Token" />
          <p className="text-sm text-muted-foreground">Claude Code:</p>
          <CopyLine text={`claude mcp add --scope user --transport http tty ${endpoint} --header "Authorization: Bearer ${created?.token ?? ""}"`} what="Command" />
          <DialogFooter>
            <Button onClick={() => setCreated(null)}>Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={Boolean(revoking)} onOpenChange={(open) => !open && !busy && setRevoking(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Revoke {revoking?.name}?</AlertDialogTitle>
            <AlertDialogDescription>Anything using it stops working immediately. OAuth connections have to be reconnected.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              onClick={(event) => {
                event.preventDefault()
                revoke()
              }}
            >
              {busy ? "Revoking..." : "Revoke"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

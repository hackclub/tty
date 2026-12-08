import * as React from "react"

export type UserRef = { slackId: string; name: string | null }
export type Balance = { approved: number; adjustments?: number; spent: number; available: number }

export type ProjectStatus = "building" | "submitted" | "changes" | "approved" | "rejected"
export type OrderStatus = "pending" | "fulfilled" | "cancelled" | "rejected"

export type Project = {
  id: string
  name: string
  description: string
  codeUrl: string
  demoUrl: string
  hackatimeProjects: string[]
  status: ProjectStatus
  reviewStage: "t1" | "t2" | null
  approvedHours: number
  approvedShells?: number
  baselineShells?: number
  shellRate?: number | null
  trackedHours: number | null
  usedAi: boolean | null
  aiUsage: string
  screenshotUrl: string
  makerNote: string
  isUpdate?: boolean
  updates?: number
  updateNote?: string
  baselineHours?: number
  trackedBaseline?: number
  pinnedSha?: string | null
  pinnedUrl?: string | null
  pinnedBranch?: string | null
  pinnedAt?: string | null
  claimedHours?: number | null
  fastPass?: boolean
  challenge?: { slug: string; title: string; multiplier: number | null } | null
  userBanned?: boolean
  submittedAt: string | null
  reviewedAt: string | null
  reviewer: UserRef | null
  claim: (UserRef & { at: string | null; active: boolean }) | null
  createdAt: string
  updatedAt: string
  user: UserRef
}

export type Order = {
  id: string
  prize: string
  prizeName: string
  quantity: number
  shells: number
  rate: number | null
  valueCents: number | null
  status: OrderStatus
  statusNote?: string
  dm?: { status: "sent" | "failed" | "skipped"; detail: string } | null
  hasFulfilmentNote?: boolean
  fulfilmentNote?: string
  userBanned?: boolean
  shipCountry?: string | null
  countryMismatch?: boolean
  createdAt: string
  user: UserRef
}

export type LogEntry = {
  id: string
  actor: UserRef
  action: string
  target: string
  user: UserRef | null
  details: Record<string, unknown>
  at: string
}

export type Paged = { total: number; pageSize: number }

export type Change = { kind: "up" | "down" | "flat" | "new"; pct: number | null }

export type Metric = { key: string; label: string; value: number; previous: number; unit: "count" | "hours" | "shells"; change: Change }

export type Attention = { key: string; label: string; count: number; severity: "urgent" | "watch"; href: string; since?: string | null; shells?: number }

export type Dashboard = {
  range: "7d" | "30d"
  generatedAt: string
  metrics: Metric[]
  queues: { t1: number; t2: number; changes: number; orders: number; unified: { failed: number; pending: number } | null }
  attention: Attention[]
  trend: { day: string; signups: number; shipped: number }[]
  activity: LogEntry[]
}

export type Analytics = {
  range: "7d" | "30d" | "all"
  start: string
  end: string
  generatedAt: string
  signups: { before: number; days: { day: string; signups: number; referred: number; organic: number }[] }
  referralShare: { referred: number; organic: number }
  projects: { day: string; building: number; t1: number; t2: number; changes: number; approved: number; rejected: number }[]
  shells: { earnedBefore: number; spentBefore: number; days: { day: string; earned: number; spent: number; cents: number; orders: number }[] }
  prizes: { prize: string; name: string; orders: number; quantity: number; shells: number; cents: number }[]
  rates: { rate: number; kind: "base" | "other"; projects: number; shells: number }[]
  baseRate: number
  reviews: {
    days: { day: string; t1: number; t2: number }[]
    medians: Record<"t1" | "t2", { seconds: number | null; reviews: number }>
    decisions: { stage: "t1" | "t2"; decision: string; n: number }[]
  }
  funnel: { key: string; label: string; n: number }[]
}

export type Furthest = "none" | "building" | "rejected" | "changes" | "t1" | "t2" | "approved"

export type Signup = {
  slackId: string
  name: string | null
  joinedAt: string | null
  referredBy: UserRef | null
  projects: number
  approvedHours: number
  furthest: Furthest
  hackatime: boolean
  identity: "complete" | "incomplete" | "missing"
}

export type IdentityFields = Record<
  "firstName" | "lastName" | "legalFirstName" | "legalLastName" | "email" | "phone" | "addressLine1" | "addressLine2" | "city" | "state" | "postalCode" | "country",
  string
> & { verificationStatus: string; ageYears: number | null; updatedAt: string | null }

export type Identity = { identity: IdentityFields | null; complete?: boolean; missing: string[] }

export type OrderDetail = { order: Order; user: UserRef & { joinedAt: string | null; banned?: boolean }; balance: Balance; otherOrders: Order[]; activity: LogEntry[] }

export type ReferralFlag = { code: string; title: string; detail: string }

export type ReferralLeader = UserRef & { code: string | null; referrals: number; active: number; passive: number; earnedPassive: number; earnedActive: number; hours: number; latest: string; flags: ReferralFlag[]; rank: number; position: number }

export type ReferralOverview = {
  leaders: ReferralLeader[]
  total: number
  pageSize: number
  flaggedCount: number
  totals: { codes: number; referrals: number; referrers: number; active: number; passive: number; earnedPassive: number; earnedActive: number; conversion: number | null; share: number | null }
  daily: { day: string; referred: number }[]
  activeHours: number
}

export type ReferrerDetail = {
  referrer: UserRef & { code: string | null }
  referred: (UserRef & { referredAt: string; joinedAt: string | null; projects: number; approvedHours: number; furthest: Furthest; active: boolean })[]
  activeHours: number
}

export type UnifiedPush = {
  projectId: string
  projectName: string | null
  projectStatus: string | null
  maker: string | null
  status: "pending" | "sending" | "sent" | "dry_run" | "failed" | "cancelled"
  attempts: number
  lastError: string
  identityBlocked?: boolean
  needsAgeJustification?: boolean
  airtableRecordId: string | null
  nextAttemptAt: string | null
  sentAt: string | null
  updatedAt: string
}

export type UnifiedOverview = { config: { sync: boolean; dryRun: boolean; missing: string[]; waiting: string }; pushes: UnifiedPush[] }

export type Rates = { baseRate: number; updatedAt: string | null }

export type ShopSettings = {
  rates: Rates
  current: { rate: number; baseRate: number }
  limits: { min: number; max: number }
  prizes: { slug: string; name: string; valueCents: number }[]
}

export type UserRow = {
  slackId: string
  name: string | null
  joinedAt: string | null
  projects: number
  referrals: number
  balance: Balance
}

export type UserDetail = {
  user: { slackId: string; name: string | null; sub: string | null; joinedAt: string | null; banned?: boolean }
  balance: Balance
  adjustments: Adjustment[]
  bans: BanRecord[]
  flags: UserFlag[]
  referralCode: string | null
  referredBy: (UserRef & { at: string }) | null
  referrals: (UserRef & { at: string; approvedHours: number; active: boolean })[]
  projects: Project[]
  orders: Order[]
  activity: LogEntry[]
}

export type Adjustment = { id: string; amount: number; reason: string; kind: "manual" | "referral_reward" | "correction"; by: UserRef; createdAt: string }
export type BanRecord = { id: string; reason: string; bannedBy: UserRef; at: string; liftedAt: string | null; liftedBy: UserRef | null }
export type UserFlag = { id: string; note: string; by: UserRef; createdAt: string; cleared: boolean; clearedAt: string | null }

export type Leader = UserRef & { referrals: number; active: number; passive: number; latest: string; code: string | null }

export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { credentials: "same-origin", ...init })
  const body = await res.json().catch(() => null)
  if (!res.ok) throw new ApiError(res.status, body?.error ?? `request failed (${res.status})`)
  return body as T
}

export function get<T>(path: string) {
  return request<T>(path)
}

export function post<T>(path: string, data: unknown) {
  return request<T>(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(data),
  })
}

export function put<T>(path: string, data: unknown) {
  return request<T>(path, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(data),
  })
}

export function upload<T>(path: string, file: File) {
  return request<T>(path, {
    method: "POST",
    headers: { "content-type": file.type, "x-filename": encodeURIComponent(file.name) },
    body: file,
  })
}

export function query(path: string, params: Record<string, string | number | undefined | null>) {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "" && value !== 0) search.set(key, String(value))
  }
  const text = search.toString()
  return text ? `${path}?${text}` : path
}

type Resource<T> = { data: T | null; error: ApiError | null; loading: boolean; reload: () => void }

export function useResource<T>(path: string | null): Resource<T> {
  const [state, setState] = React.useState<{ data: T | null; error: ApiError | null; loading: boolean }>({
    data: null,
    error: null,
    loading: Boolean(path),
  })
  const [version, setVersion] = React.useState(0)

  React.useEffect(() => {
    if (!path) return
    let live = true
    setState((s) => ({ ...s, loading: true, error: null }))
    get<T>(path)
      .then((data) => live && setState({ data, error: null, loading: false }))
      .catch((err) => live && setState((s) => ({ data: s.data, error: err instanceof ApiError ? err : new ApiError(0, String(err)), loading: false })))
    return () => {
      live = false
    }
  }, [path, version])

  const reload = React.useCallback(() => setVersion((v) => v + 1), [])
  return { ...state, reload }
}

export function useOwner(): boolean | null {
  const { data } = useResource<{ owner: boolean }>("/api/admin/me")
  return data ? data.owner === true : null
}

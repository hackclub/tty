const dateFormat = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", year: "numeric" })
const timeFormat = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" })

export function hours(value: number) {
  return `${Number.isInteger(value) ? value : value.toFixed(2).replace(/0$/, "")}h`
}

export function date(value: string | null) {
  return value ? dateFormat.format(new Date(value)) : "-"
}

export function dateTime(value: string | null) {
  return value ? timeFormat.format(new Date(value)) : "-"
}

export function ago(value: string | null) {
  if (!value) return "-"
  const seconds = (new Date(value).getTime() - Date.now()) / 1000
  const steps: [Intl.RelativeTimeFormatUnit, number][] = [
    ["year", 31536000],
    ["month", 2592000],
    ["week", 604800],
    ["day", 86400],
    ["hour", 3600],
    ["minute", 60],
  ]
  for (const [unit, size] of steps) {
    if (Math.abs(seconds) >= size) return relative.format(Math.round(seconds / size), unit)
  }
  return "just now"
}

export function displayName(user: { name: string | null; slackId: string }) {
  return user.name || user.slackId
}

const trim = (value: number) => (Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/0$/, ""))

export function shells(value: number) {
  return `${trim(value)} ${value === 1 ? "shell" : "shells"}`
}

export function dollars(cents: number) {
  const value = cents / 100
  return `$${value.toLocaleString("en", cents % 100 === 0 ? {} : { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

export function count(value: number) {
  return value.toLocaleString("en")
}

export function percent(value: number | null, digits = 0) {
  return value === null || !Number.isFinite(value) ? "-" : `${(value * 100).toFixed(digits)}%`
}

export function duration(seconds: number | null) {
  if (seconds === null) return "-"
  if (seconds < 3600) return `${Math.max(1, Math.round(seconds / 60))}m`
  if (seconds < 172800) return `${trim(Math.round((seconds / 3600) * 10) / 10)}h`
  return `${trim(Math.round((seconds / 86400) * 10) / 10)}d`
}

export function waited(value: string | null) {
  return value ? duration((Date.now() - new Date(value).getTime()) / 1000) : "-"
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

export function dayLabel(day: string) {
  const [, m, d] = day.split("-").map(Number)
  return `${MONTHS[(m ?? 1) - 1]} ${d}`
}

export function initials(name: string | null) {
  const clean = (name ?? "").trim()
  return clean ? clean[0]!.toUpperCase() : "?"
}

export function safeHref(url: string | null | undefined) {
  if (!url) return ""
  try {
    const parsed = new URL(url)
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : ""
  } catch {
    return ""
  }
}

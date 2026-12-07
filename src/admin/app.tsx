import * as React from "react"
import { ChevronDownIcon } from "lucide-react"
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/admin/components/ui/dropdown-menu"
import { cn } from "cn"
import { Button } from "@/admin/components/ui/button"
import { Toaster } from "@/admin/components/ui/sonner"
import { TooltipProvider } from "@/admin/components/ui/tooltip"
import { Empty } from "@/admin/components/common"
import { useResource } from "@/admin/lib/api"
import { initials } from "@/admin/lib/format"
import { Link, RouterProvider, useLocation } from "@/admin/lib/router"
import { ActivityPage } from "@/admin/pages/activity"
import { AnalyticsPage } from "@/admin/pages/analytics"
import { TrafficPage } from "@/admin/pages/traffic"
import { OrderPage } from "@/admin/pages/order"
import { ChallengesPage } from "@/admin/pages/challenges"
import { PrizesPage } from "@/admin/pages/prizes"
import { ShopSettingsPage } from "@/admin/pages/shop-settings"
import { SignupsPage } from "@/admin/pages/signups"
import { SystemPage } from "@/admin/pages/system"
import { TeamPage } from "@/admin/pages/team"
import { UnifiedPage } from "@/admin/pages/unified"
import { McpPage } from "@/admin/pages/mcp"
import { OrdersPage } from "@/admin/pages/orders"
import { OverviewPage } from "@/admin/pages/overview"
import { ProjectsPage } from "@/admin/pages/projects"
import { ReferralsPage } from "@/admin/pages/referrals"
import { ReviewDetailPage } from "@/admin/pages/review-detail"
import { ReviewQueuePage } from "@/admin/pages/review-queue"
import { UserPage } from "@/admin/pages/user"

type Role = "admin" | "reviewer"

type Me = { admin: { slackId: string; name: string }; role: Role; badges: { review: number; orders: number } }

type NavItem = { to: string; label: string; badge: "review" | "orders" | null; also?: string[]; reviewer?: boolean }

const NAV: { label: string | null; items: NavItem[] }[] = [
  {
    label: null,
    items: [
      { to: "/", label: "Overview", badge: null },
      { to: "/review", label: "Review", badge: "review", reviewer: true },
      { to: "/orders", label: "Orders", badge: "orders" },
    ],
  },
  {
    label: "People and projects",
    items: [
      { to: "/signups", label: "Signups", badge: null, also: ["/users"] },
      { to: "/projects", label: "Projects", badge: null },
      { to: "/referrals", label: "Referrals", badge: null },
      { to: "/analytics", label: "Analytics", badge: null },
      { to: "/traffic", label: "Traffic", badge: null },
    ],
  },
  {
    label: "Operations",
    items: [
      { to: "/unified", label: "Unified", badge: null },
      { to: "/prizes", label: "Prizes", badge: null },
      { to: "/challenges", label: "Challenges", badge: null },
      { to: "/shop-settings", label: "Shop settings", badge: null },
      { to: "/team", label: "Team", badge: null },
      { to: "/mcp", label: "MCP", badge: null },
      { to: "/activity", label: "Activity", badge: null },
      { to: "/system", label: "System", badge: null },
    ],
  },
]

function section(path: string) {
  const first = path.split("/")[1] ?? ""
  return first ? `/${first}` : "/"
}

function route(path: string, role: Role | null): { title: string; page: React.ReactNode } {
  const parts = path.split("/").filter(Boolean)
  const [head, id] = parts
  if (!role) return { title: "tty admin", page: null }
  if (role === "reviewer" && head !== "review") {
    if (!head) return { title: "Review", page: <ReviewQueuePage /> }
    return { title: "Not available", page: <Empty title="Reviewers can only open the review queues" /> }
  }
  if (!head) return { title: "Overview", page: <OverviewPage /> }
  if (head === "review" && id && /^\d+$/.test(id)) return { title: `Review #${id}`, page: <ReviewDetailPage id={id} /> }
  if (head === "review" && !id) return { title: "Review", page: <ReviewQueuePage /> }
  if (head === "projects" && !id) return { title: "Projects", page: <ProjectsPage /> }
  if (head === "orders" && id && /^\d+$/.test(id)) return { title: `Order #${id}`, page: <OrderPage id={id} /> }
  if (head === "orders" && !id) return { title: "Orders", page: <OrdersPage /> }
  if (head === "users" && id) return { title: "User", page: <UserPage slackId={decodeURIComponent(id)} /> }
  if (head === "users" || head === "signups") return { title: "Signups", page: <SignupsPage /> }
  if (head === "referrals") return { title: "Referrals", page: <ReferralsPage /> }
  if (head === "analytics") return { title: "Analytics", page: <AnalyticsPage /> }
  if (head === "traffic") return { title: "Traffic", page: <TrafficPage /> }
  if (head === "unified") return { title: "Unified", page: <UnifiedPage /> }
  if (head === "prizes") return { title: "Prizes", page: <PrizesPage /> }
  if (head === "challenges") return { title: "Challenges", page: <ChallengesPage /> }
  if (head === "shop-settings") return { title: "Shop settings", page: <ShopSettingsPage /> }
  if (head === "system") return { title: "System", page: <SystemPage /> }
  if (head === "team") return { title: "Team", page: <TeamPage /> }
  if (head === "mcp") return { title: "MCP", page: <McpPage /> }
  if (head === "activity") return { title: "Activity", page: <ActivityPage /> }
  return { title: "Not found", page: <Empty title="There's no admin page here" /> }
}

const SITE_TABS = [
  ["/", "tty"],
  ["/terminal", "Terminal"],
  ["/me/projects", "Projects"],
  ["/me/shop", "Shop"],
  ["/me/refer", "Refer"],
  ["/guides/", "Guides"],
]

function TabBar({ me }: { me: Me | null }) {
  const name = me?.admin.name ?? ""
  const current = React.useRef<HTMLAnchorElement>(null)
  React.useEffect(() => {
    const el = current.current
    if (el) el.parentElement!.scrollLeft = el.offsetLeft + el.offsetWidth - el.parentElement!.clientWidth + 72
  }, [])
  return (
    <div className="flex min-w-0 flex-none items-center gap-2">
      <nav aria-label="site" className="no-scrollbar relative flex min-w-0 flex-1 items-center gap-1 overflow-x-auto pr-7 max-sm:[mask-image:linear-gradient(to_right,#000_calc(100%-32px),transparent)] sm:pr-0">
        {SITE_TABS.map(([href, label]) => (
          <a key={href} href={href} className="inline-flex h-[34px] flex-none items-center rounded-[9px] border border-transparent px-3.5 text-[13.5px] font-medium whitespace-nowrap text-muted-foreground transition-colors hover:bg-[#1f1f22] hover:text-foreground">
            {label}
          </a>
        ))}
        <Link ref={current} to="/" aria-current="page" className="inline-flex h-[34px] flex-none items-center rounded-[9px] border border-[#3b3e45] bg-[#2a2c31] px-3.5 text-[13.5px] font-medium whitespace-nowrap text-white">
          Admin
        </Link>
      </nav>
      {me ? (
        <a href="/me" className="inline-flex h-[34px] flex-none items-center gap-2 rounded-full py-0 pr-3 pl-1 text-[13.5px] font-medium text-muted-foreground transition-colors hover:bg-[#1f1f22] hover:text-foreground max-sm:pr-1">
          <span className="grid size-[26px] place-items-center rounded-full bg-gradient-to-br from-[#3b3e45] to-[#26272b] text-xs font-semibold text-foreground" aria-hidden="true">
            {initials(name)}
          </span>
          <span className="max-w-[16ch] truncate max-sm:hidden">{name}</span>
        </a>
      ) : null}
    </div>
  )
}

function isCurrent(item: NavItem, current: string) {
  return current === item.to || Boolean(item.also?.includes(current))
}

function SideNav({ me, groups, current }: { me: Me | null; groups: NavGroup[]; current: string }) {
  return (
    <nav aria-label="admin" className="hidden w-[208px] flex-none md:block">
      <div className="sticky top-6 grid gap-7">
        {groups.map((group) => (
          <div key={group.label ?? "main"}>
            {group.label ? <p className="mb-1 text-[12.5px] text-faint">{group.label}</p> : null}
            <ul className="border-t border-border">
              {group.items.map((item) => {
                const count = item.badge && me ? me.badges[item.badge] : 0
                const on = isCurrent(item, current)
                return (
                  <li key={item.to}>
                    <Link
                      to={item.to}
                      aria-current={on ? "page" : undefined}
                      className={cn("flex items-center gap-2 border-b border-border px-1.5 py-2.5 text-[14.5px] transition-colors hover:bg-hover hover:text-foreground", on ? "font-medium text-foreground" : "text-muted-foreground")}
                    >
                      <span className={cn("size-1.5 flex-none rounded-full", on ? "bg-foreground" : "bg-transparent")} aria-hidden="true" />
                      <span className="min-w-0 flex-1 truncate">{item.label}</span>
                      {count ? <span className="text-[13px] text-muted-foreground tabular-nums">{count}</span> : null}
                    </Link>
                  </li>
                )
              })}
            </ul>
          </div>
        ))}
        <a href="/" className="px-1.5 text-[14px] text-faint underline-offset-4 hover:text-foreground hover:underline">
          Back to tty
        </a>
      </div>
    </nav>
  )
}

function MenuNav({ me, groups, current }: { me: Me | null; groups: NavGroup[]; current: string }) {
  const active = groups.flatMap((g) => g.items).find((item) => isCurrent(item, current))
  return (
    <div className="mb-6 md:hidden">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" className="w-full justify-between" aria-label="Admin sections">
            <span>{active?.label ?? "Menu"}</span>
            <ChevronDownIcon />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-(--radix-dropdown-menu-trigger-width)">
          {groups.map((group) => (
            <DropdownMenuGroup key={group.label ?? "main"}>
              {group.label ? <DropdownMenuLabel className="text-faint">{group.label}</DropdownMenuLabel> : null}
              {group.items.map((item) => {
                const count = item.badge && me ? me.badges[item.badge] : 0
                return (
                  <DropdownMenuItem key={item.to} asChild>
                    <Link to={item.to} className="justify-between">
                      <span>{item.label}</span>
                      {count ? <span className="text-muted-foreground tabular-nums">{count}</span> : null}
                    </Link>
                  </DropdownMenuItem>
                )
              })}
            </DropdownMenuGroup>
          ))}
          <DropdownMenuItem asChild>
            <a href="/">Back to tty</a>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

type NavGroup = { label: string | null; items: NavItem[] }

function Shell() {
  const { path } = useLocation()
  const me = useResource<Me>("/api/admin/me")
  const reloadMe = me.reload
  const seen = React.useRef(path)
  React.useEffect(() => {
    if (seen.current === path) return
    seen.current = path
    reloadMe()
  }, [path, reloadMe])
  const role = me.data?.role ?? null
  const { title, page } = route(path, role)
  const groups: NavGroup[] = NAV.map((group) => ({ ...group, items: group.items.filter((item) => role === "admin" || (role === "reviewer" && item.reviewer)) })).filter((group) => group.items.length)
  const current = section(path) === "/" && role === "reviewer" ? "/review" : section(path)

  React.useEffect(() => {
    document.title = `${title} - tty admin`
  }, [title])

  return (
    <div className="grid min-h-dvh grid-cols-[minmax(0,1fr)] p-2">
      <main className="flex min-w-0 flex-col rounded-[18px] bg-background p-3">
        <TabBar me={me.data} />
        <div className="mx-auto flex w-full max-w-[1400px] min-w-0 flex-1 gap-10 px-[clamp(8px,3vw,32px)] pt-[clamp(28px,6vh,56px)] pb-14">
          <SideNav me={me.data} groups={groups} current={current} />
          <div className="min-w-0 flex-1">
            <MenuNav me={me.data} groups={groups} current={current} />
            {page}
          </div>
        </div>
      </main>
    </div>
  )
}

export function App() {
  return (
    <RouterProvider>
      <TooltipProvider delayDuration={300}>
        <Shell />
        <Toaster position="bottom-center" richColors={false} closeButton />
      </TooltipProvider>
    </RouterProvider>
  )
}

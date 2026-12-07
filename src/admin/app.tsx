import * as React from "react"
import {
  ActivityIcon,
  ArrowUpRightIcon,
  BarChart3Icon,
  ClipboardCheckIcon,
  CogIcon,
  FolderGit2Icon,
  GiftIcon,
  LayoutDashboardIcon,
  SendIcon,
  ServerCogIcon,
  ShieldIcon,
  ShoppingBagIcon,
  UsersIcon,
} from "lucide-react"
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
  useSidebar,
} from "@/admin/components/ui/sidebar"
import { Toaster } from "@/admin/components/ui/sonner"
import { TooltipProvider } from "@/admin/components/ui/tooltip"
import { Empty } from "@/admin/components/common"
import { useResource } from "@/admin/lib/api"
import { initials } from "@/admin/lib/format"
import { Link, RouterProvider, useLocation } from "@/admin/lib/router"
import { ActivityPage } from "@/admin/pages/activity"
import { AnalyticsPage } from "@/admin/pages/analytics"
import { OrderPage } from "@/admin/pages/order"
import { ShopSettingsPage } from "@/admin/pages/shop-settings"
import { SignupsPage } from "@/admin/pages/signups"
import { SystemPage } from "@/admin/pages/system"
import { TeamPage } from "@/admin/pages/team"
import { UnifiedPage } from "@/admin/pages/unified"
import { OrdersPage } from "@/admin/pages/orders"
import { OverviewPage } from "@/admin/pages/overview"
import { ProjectsPage } from "@/admin/pages/projects"
import { ReferralsPage } from "@/admin/pages/referrals"
import { ReviewDetailPage } from "@/admin/pages/review-detail"
import { ReviewQueuePage } from "@/admin/pages/review-queue"
import { UserPage } from "@/admin/pages/user"

type Role = "admin" | "reviewer"

type Me = { admin: { slackId: string; name: string }; role: Role; badges: { review: number; orders: number } }

type NavItem = { to: string; label: string; icon: React.ComponentType; badge: "review" | "orders" | null; also?: string[]; reviewer?: boolean }

const NAV: { label: string | null; items: NavItem[] }[] = [
  {
    label: null,
    items: [
      { to: "/", label: "Overview", icon: LayoutDashboardIcon, badge: null },
      { to: "/review", label: "Review", icon: ClipboardCheckIcon, badge: "review", reviewer: true },
      { to: "/orders", label: "Orders", icon: ShoppingBagIcon, badge: "orders" },
    ],
  },
  {
    label: "People and projects",
    items: [
      { to: "/signups", label: "Signups", icon: UsersIcon, badge: null, also: ["/users"] },
      { to: "/projects", label: "Projects", icon: FolderGit2Icon, badge: null },
      { to: "/referrals", label: "Referrals", icon: GiftIcon, badge: null },
      { to: "/analytics", label: "Analytics", icon: BarChart3Icon, badge: null },
    ],
  },
  {
    label: "Operations",
    items: [
      { to: "/unified", label: "Unified", icon: SendIcon, badge: null },
      { to: "/shop-settings", label: "Shop settings", icon: CogIcon, badge: null },
      { to: "/team", label: "Team", icon: ShieldIcon, badge: null },
      { to: "/activity", label: "Activity", icon: ActivityIcon, badge: null },
      { to: "/system", label: "System", icon: ServerCogIcon, badge: null },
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
  if (head === "unified") return { title: "Unified", page: <UnifiedPage /> }
  if (head === "shop-settings") return { title: "Shop settings", page: <ShopSettingsPage /> }
  if (head === "system") return { title: "System", page: <SystemPage /> }
  if (head === "team") return { title: "Team", page: <TeamPage /> }
  if (head === "activity") return { title: "Activity", page: <ActivityPage /> }
  return { title: "Not found", page: <Empty title="There's no admin page here" /> }
}

function Nav({ me, items }: { me: Me | null; items: NavItem[] }) {
  const { path } = useLocation()
  const { setOpenMobile } = useSidebar()
  const current = section(path) === "/" && me?.role === "reviewer" ? "/review" : section(path)
  return (
    <SidebarMenu>
      {items.map((item) => {
        const count = item.badge && me ? me.badges[item.badge] : 0
        return (
          <SidebarMenuItem key={item.to}>
            <SidebarMenuButton asChild isActive={current === item.to || Boolean(item.also?.includes(current))} tooltip={item.label}>
              <Link to={item.to} onClick={() => setOpenMobile(false)}>
                <item.icon />
                <span>{item.label}</span>
              </Link>
            </SidebarMenuButton>
            {count ? <SidebarMenuBadge className="tabular-nums">{count}</SidebarMenuBadge> : null}
          </SidebarMenuItem>
        )
      })}
    </SidebarMenu>
  )
}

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
  const nav = NAV.map((group) => ({ ...group, items: group.items.filter((item) => role === "admin" || (role === "reviewer" && item.reviewer)) })).filter((group) => group.items.length)

  React.useEffect(() => {
    document.title = `${title} - tty admin`
  }, [title])

  return (
    <SidebarProvider>
      <Sidebar variant="inset" collapsible="offcanvas">
        <SidebarHeader>
          <Link to="/" className="flex items-center gap-2.5 rounded-lg px-2 py-1.5">
            <img src="/ico.png" alt="" width={24} height={24} className="size-6 rounded-md" />
            <span className="text-[15px] font-semibold tracking-tight text-foreground">tty admin</span>
          </Link>
        </SidebarHeader>
        <SidebarContent>
          {nav.map((group) => (
            <SidebarGroup key={group.label ?? "main"}>
              {group.label ? <SidebarGroupLabel>{group.label}</SidebarGroupLabel> : null}
              <SidebarGroupContent>
                <Nav me={me.data} items={group.items} />
              </SidebarGroupContent>
            </SidebarGroup>
          ))}
        </SidebarContent>
        <SidebarFooter>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton asChild>
                <a href="/">
                  <ArrowUpRightIcon />
                  <span>Back to tty</span>
                </a>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
          {me.data ? (
            <div className="flex items-center gap-2.5 px-2 py-1.5">
              <span className="grid size-7 flex-none place-items-center rounded-full bg-gradient-to-br from-[#3b3e45] to-[#26272b] text-xs font-semibold text-foreground">
                {initials(me.data.admin.name)}
              </span>
              <span className="min-w-0 leading-tight">
                <span className="block truncate text-sm text-foreground">{me.data.admin.name}</span>
                <span className="block truncate font-mono text-[11px] text-faint">{me.data.admin.slackId}</span>
              </span>
            </div>
          ) : null}
        </SidebarFooter>
      </Sidebar>
      <SidebarInset className="min-w-0">
        <header className="sticky top-0 z-20 flex h-12 items-center gap-2 border-b border-border bg-background/90 px-3 backdrop-blur md:rounded-t-xl md:px-4">
          <SidebarTrigger className="-ml-1" />
          <span className="h-4 w-px bg-border" aria-hidden="true" />
          <span className="truncate text-sm font-medium">{title}</span>
        </header>
        <div className="mx-auto w-full max-w-6xl min-w-0 px-4 pt-6 pb-16 md:px-8 md:pt-8">{page}</div>
      </SidebarInset>
    </SidebarProvider>
  )
}

export function App() {
  return (
    <RouterProvider>
      <TooltipProvider delayDuration={300}>
        <Shell />
        <Toaster position="bottom-right" richColors={false} closeButton />
      </TooltipProvider>
    </RouterProvider>
  )
}

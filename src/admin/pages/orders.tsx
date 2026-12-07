import * as React from "react"
import { cn } from "cn"
import { ShoppingBagIcon } from "lucide-react"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/admin/components/ui/table"
import { Tabs, TabsList, TabsTrigger } from "@/admin/components/ui/tabs"
import { Empty, Failure, PageHeader, Pager, Panel, RowsSkeleton, SearchBox, StatusBadge, Toolbar, UserLink } from "@/admin/components/common"
import { OrderActions } from "@/admin/components/order-actions"
import { query, useResource, type Order, type Paged } from "@/admin/lib/api"
import { ago, dateTime, dollars, shells } from "@/admin/lib/format"
import { Link, useQueryState } from "@/admin/lib/router"

const STATUSES = [
  ["pending", "Pending"],
  ["fulfilled", "Fulfilled"],
  ["rejected", "Rejected"],
  ["cancelled", "Cancelled"],
  ["all", "All"],
] as const

export function OrderTable({ orders, onChange, showUser = true, dim = false }: { orders: Order[]; onChange: (order: Order) => void; showUser?: boolean; dim?: boolean }) {
  return (
    <Table className={cn(dim && "opacity-60")}>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead className="pl-4">Order</TableHead>
          {showUser ? <TableHead className="hidden md:table-cell">User</TableHead> : null}
          <TableHead className="text-right">Shells</TableHead>
          <TableHead className="hidden text-right sm:table-cell">Value</TableHead>
          <TableHead>Status</TableHead>
          <TableHead className="hidden lg:table-cell">Placed</TableHead>
          <TableHead className="pr-4 text-right">
            <span className="sr-only">Actions</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {orders.map((order) => (
          <TableRow key={order.id}>
            <TableCell className="max-w-[16rem] pl-4">
              <Link to={`/orders/${order.id}`} className="block truncate font-medium underline-offset-4 hover:underline">
                {order.quantity > 1 ? `${order.quantity} x ` : ""}
                {order.prizeName}
              </Link>
              <span className="text-xs text-faint">
                #{order.id}
                {showUser ? <span className="md:hidden"> by {order.user.name ?? order.user.slackId}</span> : null}
              </span>
            </TableCell>
            {showUser ? (
              <TableCell className="hidden max-w-[12rem] md:table-cell">
                <UserLink user={order.user} showId />
              </TableCell>
            ) : null}
            <TableCell className="text-right tabular-nums">{shells(order.shells)}</TableCell>
            <TableCell className="hidden text-right sm:table-cell">
              <span className="tabular-nums">{order.valueCents !== null ? dollars(order.valueCents) : "-"}</span>
              {order.rate !== null ? <span className="block text-xs text-faint tabular-nums">at ${order.rate}/shell</span> : null}
            </TableCell>
            <TableCell>
              <StatusBadge status={order.status} />
            </TableCell>
            <TableCell className="hidden text-muted-foreground lg:table-cell" title={dateTime(order.createdAt)}>
              {ago(order.createdAt)}
            </TableCell>
            <TableCell className="pr-4">
              <OrderActions order={order} onDone={(result) => onChange(result.order)} />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}

export function OrdersPage() {
  const [status, setStatus] = useQueryState("status", "pending")
  const [q, setQ] = useQueryState("q")
  const [offset, setOffset] = useQueryState("offset", "0")
  const { data, error, loading, reload } = useResource<{ orders: Order[] } & Paged>(
    query("/api/admin/orders", { status: status === "all" ? "" : status, q, offset: Number(offset) || 0 }),
  )
  const [changed, setChanged] = React.useState<Record<string, Order>>({})
  React.useEffect(() => setChanged({}), [data])
  const orders = (data?.orders ?? []).map((o) => changed[o.id] ?? o)

  return (
    <>
      <PageHeader title="Orders" description="Shop orders, oldest pending first. Rejecting refunds the shells, reopening spends them again. Value is what the prize costs to fulfil." />
      <Tabs value={status} onValueChange={setStatus} className="mb-4">
        <div className="-mx-1 overflow-x-auto px-1 pb-1 no-scrollbar">
          <TabsList>
            {STATUSES.map(([value, label]) => (
              <TabsTrigger key={value} value={value} className="px-3">
                {label}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
      </Tabs>
      <Toolbar>
        <SearchBox value={q} onChange={setQ} placeholder="Search prize, user or #id" />
        {data ? <p className="text-sm text-muted-foreground tabular-nums">{data.total} orders</p> : null}
      </Toolbar>
      <Panel>
        {error && !data ? (
          <Failure error={error} onRetry={reload} />
        ) : !data ? (
          <RowsSkeleton />
        ) : !orders.length ? (
          <Empty title={q ? "No matching orders" : status === "pending" ? "No pending orders" : "No orders here"} icon={ShoppingBagIcon}>
            {status === "pending" && !q ? "New shop orders show up here." : null}
          </Empty>
        ) : (
          <>
            <OrderTable orders={orders} dim={loading} onChange={(order) => setChanged((c) => ({ ...c, [order.id]: order }))} />
            <Pager offset={Number(offset) || 0} total={data.total} pageSize={data.pageSize} onChange={(n) => setOffset(String(n))} />
          </>
        )}
      </Panel>
    </>
  )
}

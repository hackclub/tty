import * as React from "react"
import { ArrowLeftIcon } from "lucide-react"
import { Button } from "@/admin/components/ui/button"
import { Skeleton } from "@/admin/components/ui/skeleton"
import { ActivityList } from "@/admin/components/activity-list"
import { Failure, Panel, Section, StatusBadge, UserLink } from "@/admin/components/common"
import { FulfilmentNote } from "@/admin/components/fulfilment-note"
import { FulfilmentPanel } from "@/admin/components/fulfilment"
import { OrderActions } from "@/admin/components/order-actions"
import { OrderTable } from "@/admin/pages/orders"
import { useResource, type Order, type OrderDetail } from "@/admin/lib/api"
import { ago, date, dateTime, dollars, shells } from "@/admin/lib/format"
import { Link } from "@/admin/lib/router"

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-2 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-right">{children}</dd>
    </div>
  )
}

export function OrderPage({ id }: { id: string }) {
  const { data, error, reload } = useResource<OrderDetail>(`/api/admin/orders?id=${encodeURIComponent(id)}`)
  const [order, setOrder] = React.useState<Order | null>(null)
  React.useEffect(() => setOrder(data?.order ?? null), [data])

  if (error && !data) {
    return (
      <Panel>
        <Failure error={error} onRetry={reload} />
      </Panel>
    )
  }
  if (!data || !order) {
    return (
      <div className="grid gap-4">
        <Skeleton className="h-10 w-72 bg-muted" />
        <div className="grid gap-4 lg:grid-cols-2">
          <Skeleton className="h-64 bg-muted" />
          <Skeleton className="h-64 bg-muted" />
        </div>
      </div>
    )
  }

  return (
    <>
      <Button variant="ghost" size="sm" asChild className="-ml-2 mb-4">
        <Link to="/orders">
          <ArrowLeftIcon data-icon="inline-start" />
          Orders
        </Link>
      </Button>
      <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <p className="text-sm text-muted-foreground">Order #{order.id}</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight text-balance sm:text-[28px]">
            {order.quantity > 1 ? `${order.quantity} x ` : ""}
            {order.prizeName}
          </h1>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            <StatusBadge status={order.status} />
            <span>placed {ago(order.createdAt)}</span>
            {data.user.banned ? <span className="text-bad">buyer is banned</span> : null}
            {order.dm ? <span className={order.dm.status === "failed" ? "text-bad" : undefined}>DM {order.dm.status}{order.dm.detail ? `: ${order.dm.detail}` : ""}</span> : null}
          </div>
        </div>
        <OrderActions
          order={order}
          onDone={(result) => {
            setOrder(result.order)
            reload()
          }}
        />
      </header>

      <div className="grid items-start gap-6 lg:grid-cols-2">
        <div className="grid gap-6">
          <Section title="Order">
            <dl className="divide-y divide-border">
              <Row label="Shells spent">{shells(order.shells)}</Row>
              <Row label="Rate">{order.rate !== null ? `$${order.rate} per shell` : "-"}</Row>
              <Row label="Value">{order.valueCents !== null ? dollars(order.valueCents) : "-"}</Row>
              <Row label="Quantity">{order.quantity}</Row>
              <Row label="Ship country">
                {order.shipCountry ?? "-"}
                {order.countryMismatch ? <span className="ml-2 text-bad">differs from the maker's current country</span> : null}
              </Row>
              <Row label="Placed">{dateTime(order.createdAt)}</Row>
            </dl>
          </Section>
          {order.statusNote ? (
            <Section title={order.status === "rejected" ? "Rejection reason" : "Reason"}>
              <p className="text-sm whitespace-pre-line text-pretty">{order.statusNote}</p>
            </Section>
          ) : null}
          <FulfilmentNote order={order} onSaved={(next) => setOrder(next)} />
          <Section title="Buyer">
            <div className="mb-3">
              <UserLink user={data.user} showId />
              <p className="mt-1 text-xs text-faint">joined {date(data.user.joinedAt)}</p>
            </div>
            <dl className="divide-y divide-border">
              <Row label="Earned">{shells(data.balance.approved)}</Row>
              <Row label="Spent">{shells(data.balance.spent)}</Row>
              <Row label="Available">{shells(data.balance.available)}</Row>
            </dl>
          </Section>
        </div>
        <FulfilmentPanel order={order.id} />
      </div>

      {data.otherOrders.length ? (
        <div className="mt-8">
          <h2 className="mb-3 text-base font-semibold">
            Their other orders <span className="font-normal text-muted-foreground tabular-nums">{data.otherOrders.length}</span>
          </h2>
          <Panel>
            <OrderTable orders={data.otherOrders} showUser={false} onChange={() => reload()} />
          </Panel>
        </div>
      ) : null}

      <div className="mt-8">
        <h2 className="mb-3 text-base font-semibold">History</h2>
        <Panel>
          <ActivityList entries={data.activity} compact />
        </Panel>
      </div>
    </>
  )
}

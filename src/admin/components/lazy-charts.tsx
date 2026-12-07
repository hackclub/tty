import * as React from "react"
import { Skeleton } from "@/admin/components/ui/skeleton"
import type { DayChartProps } from "@/admin/components/charts"

const LoadedDayChart = React.lazy(() => import("@/admin/components/charts").then((m) => ({ default: m.DayChart })))

export function DayChart(props: DayChartProps) {
  return (
    <React.Suspense fallback={<Skeleton className="w-full bg-muted" style={{ height: props.height ?? 240 }} />}>
      <LoadedDayChart {...props} />
    </React.Suspense>
  )
}

export type { Series } from "@/admin/components/charts"

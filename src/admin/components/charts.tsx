import * as React from "react"
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Line, LineChart, XAxis, YAxis } from "recharts"
import { ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/admin/components/ui/chart"
import { dayLabel } from "@/admin/lib/format"

export type Series = { key: string; label: string; color: string }

export type DayChartProps = {
  data: ({ day: string } & Record<string, number | string>)[]
  series: Series[]
  kind: "bar" | "stacked" | "line" | "area"
  height?: number
  format?: (value: number) => string
  axisFormat?: (value: number) => string
  legend?: boolean
  decimals?: boolean
}

const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 })

function row(format: (value: number) => string, config: ChartConfig) {
  return (value: unknown, name: unknown) => {
    const key = String(name)
    return (
      <div className="flex w-full items-center gap-2">
        <span className="size-2.5 shrink-0 rounded-[2px]" style={{ background: `var(--color-${key})` }} aria-hidden="true" />
        <span className="flex-1 text-muted-foreground">{config[key]?.label ?? key}</span>
        <span className="font-mono font-medium text-foreground tabular-nums">{typeof value === "number" ? format(value) : String(value)}</span>
      </div>
    )
  }
}

export function DayChart({ data, series, kind, height = 240, format = (v) => v.toLocaleString("en"), axisFormat = (v) => compact.format(v), legend = series.length > 1, decimals = false }: DayChartProps) {
  const config = React.useMemo(() => Object.fromEntries(series.map((s) => [s.key, { label: s.label, color: s.color }])) as ChartConfig, [series])
  const parts = [
    <CartesianGrid key="grid" vertical={false} strokeDasharray="3 3" />,
    <XAxis key="x" dataKey="day" tickLine={false} axisLine={false} tickMargin={8} minTickGap={28} tickFormatter={dayLabel} />,
    <YAxis key="y" tickLine={false} axisLine={false} width={40} tickMargin={4} allowDecimals={decimals} tickFormatter={axisFormat} />,
    <ChartTooltip
      key="tip"
      cursor={kind === "bar" || kind === "stacked" ? { fill: "var(--muted)", opacity: 0.6 } : { stroke: "var(--border)" }}
      content={<ChartTooltipContent className="min-w-40 bg-popover" labelFormatter={(_, payload) => dayLabel(String(payload?.[0]?.payload?.day ?? ""))} formatter={row(format, config)} />}
    />,
    legend ? <ChartLegend key="legend" content={<ChartLegendContent className="flex-wrap" />} /> : null,
  ]
  const style = { height }
  if (kind === "line") {
    return (
      <ChartContainer config={config} className="aspect-auto w-full" style={style}>
        <LineChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
          {parts}
          {series.map((s) => (
            <Line key={s.key} dataKey={s.key} type="monotone" stroke={`var(--color-${s.key})`} strokeWidth={2} dot={false} activeDot={{ r: 3 }} isAnimationActive={false} />
          ))}
        </LineChart>
      </ChartContainer>
    )
  }
  if (kind === "area") {
    return (
      <ChartContainer config={config} className="aspect-auto w-full" style={style}>
        <AreaChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
          {parts}
          {series.map((s) => (
            <Area key={s.key} dataKey={s.key} type="monotone" stroke={`var(--color-${s.key})`} fill={`var(--color-${s.key})`} fillOpacity={0.15} strokeWidth={2} isAnimationActive={false} />
          ))}
        </AreaChart>
      </ChartContainer>
    )
  }
  return (
    <ChartContainer config={config} className="aspect-auto w-full" style={style}>
      <BarChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }} barCategoryGap={data.length > 60 ? 1 : "20%"}>
        {parts}
        {series.map((s, i) => (
          <Bar
            key={s.key}
            dataKey={s.key}
            stackId={kind === "stacked" ? "stack" : undefined}
            fill={`var(--color-${s.key})`}
            radius={kind === "stacked" ? (i === series.length - 1 ? [3, 3, 0, 0] : 0) : [3, 3, 0, 0]}
            isAnimationActive={false}
          />
        ))}
      </BarChart>
    </ChartContainer>
  )
}

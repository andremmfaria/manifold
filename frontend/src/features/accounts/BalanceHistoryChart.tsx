import { Area, AreaChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card'
import {
  BALANCE_RANGE_LABELS,
  BalanceRangeSelector,
  type BalanceRangePreset,
} from './BalanceRangeSelector'

export function BalanceHistoryChart({
  data,
  range,
  onRangeChange,
}: {
  data: Array<{ recorded_at: string; current: string | null }>
  /** Selected range preset — when provided, renders the comp's segmented range control. */
  range?: BalanceRangePreset
  onRangeChange?: (preset: BalanceRangePreset) => void
}) {
  const chartData = data.map((item) => ({
    recorded_at: new Date(item.recorded_at).toLocaleDateString(),
    current: item.current ? Number(item.current) : null,
  }))

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-4 space-y-0">
        <div>
          <CardTitle>Balance History</CardTitle>
          {range && (
            <p className="mt-1 text-xs text-muted-foreground">{BALANCE_RANGE_LABELS[range]}</p>
          )}
        </div>
        {range && onRangeChange && <BalanceRangeSelector value={range} onChange={onRangeChange} />}
      </CardHeader>
      <CardContent>
        <div className="h-64">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={chartData}>
              <XAxis
                dataKey="recorded_at"
                tick={{ fill: 'var(--muted-foreground)', fontSize: 12 }}
                axisLine={{ stroke: 'var(--border)' }}
                tickLine={false}
              />
              <YAxis
                tick={{ fill: 'var(--muted-foreground)', fontSize: 12 }}
                axisLine={false}
                tickLine={false}
                width={60}
              />
              <Tooltip
                contentStyle={{
                  backgroundColor: 'var(--card)',
                  border: '1px solid var(--border)',
                  borderRadius: '0.75rem',
                  color: 'var(--foreground)',
                  fontSize: 12,
                }}
              />
              <Area
                type="monotone"
                dataKey="current"
                stroke="var(--chart-1)"
                fill="var(--chart-1)"
                fillOpacity={0.15}
                strokeWidth={2}
                dot={false}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </CardContent>
    </Card>
  )
}

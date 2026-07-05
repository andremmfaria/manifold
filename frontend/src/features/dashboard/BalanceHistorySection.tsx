import { useGetBalanceHistory } from '@/generated/accounts/accounts'
import { BalanceHistoryChart } from '@/features/accounts/BalanceHistoryChart'
import { Skeleton } from '@/components/ui/skeleton'

// Phase I.11 (plan §9 item 11): resolves the Overview balance-history chart's Phase 4 open
// question in favor of a real cross-account aggregate endpoint, replacing the interim
// per-account fallback the widget grid kept through cutover. Reuses the existing
// BalanceHistoryChart component (originally built for the single-account detail page) -- one
// chart per currency present across the caller's accounts, since the aggregate groups by
// currency rather than force-summing mismatched currencies together.
export function BalanceHistorySection() {
  const { data: result, isLoading } = useGetBalanceHistory()
  const points = result?.status === 200 ? result.data : []

  if (isLoading) {
    return <Skeleton className="h-64 rounded-xl" />
  }

  if (points.length === 0) {
    return null
  }

  const byCurrency = new Map<string, Array<{ recorded_at: string; current: string | null }>>()
  for (const p of points) {
    const list = byCurrency.get(p.currency)
    const entry = { recorded_at: p.date, current: p.total }
    if (list) {
      list.push(entry)
    } else {
      byCurrency.set(p.currency, [entry])
    }
  }

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      {[...byCurrency.entries()].map(([currency, series]) => (
        <BalanceHistoryChartWithCurrency key={currency} currency={currency} data={series} />
      ))}
    </div>
  )
}

function BalanceHistoryChartWithCurrency({
  currency,
  data,
}: {
  currency: string
  data: Array<{ recorded_at: string; current: string | null }>
}) {
  return (
    <div>
      {/* Only labeled when there's more than one currency in play -- BalanceHistoryChart's own
          title ("Balance History") is sufficient in the common single-currency case. */}
      <BalanceHistoryChart data={data} />
      <p className="mt-1 text-xs text-muted-foreground text-right">{currency}</p>
    </div>
  )
}

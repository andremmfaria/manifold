import type { DashboardSummary } from '@/generated/models'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { TransactionTable } from '@/features/transactions/TransactionTable'
import { useTransactions } from '@/features/transactions/useTransactions'
import { UpcomingDebitsWidget } from './UpcomingDebitsWidget'
import { AlarmsListWidget } from './widgets/AlarmsListWidget'
import { BalanceByAccountWidget } from './widgets/BalanceByAccountWidget'
import { ConnectionHealthWidget } from './widgets/ConnectionHealthWidget'
import { WidgetPicker } from './WidgetPicker'
import { WIDGET_LABELS, useDashboardWidgets, type WidgetType } from './useDashboardWidgets'

const RECENT_TRANSACTIONS_CAP = 8

// Widget-to-endpoint mapping (plan §8 Phase 4, B-2): Recent transactions -> /transactions,
// capped/sorted client-side (the contract's list-transactions op has no `limit`/sort param;
// sorting/capping a small recent slice here is cheap and matches TransactionTable's existing
// display format).
function RecentTransactionsWidget() {
  const { data = [], isLoading } = useTransactions()

  if (isLoading) {
    return (
      <div className="space-y-2 p-4">
        <Skeleton className="h-8 w-full" />
        <Skeleton className="h-8 w-full" />
      </div>
    )
  }

  const items = data
    .slice()
    .sort((a, b) => (b.transaction_date ?? '').localeCompare(a.transaction_date ?? ''))
    .slice(0, RECENT_TRANSACTIONS_CAP)

  return <TransactionTable items={items} />
}

function WidgetSlotContent({
  type,
  dashboardSummary,
}: {
  type: WidgetType
  dashboardSummary: DashboardSummary
}) {
  switch (type) {
    case 'recent_transactions':
      return <RecentTransactionsWidget />
    case 'upcoming_debits':
      return <UpcomingDebitsWidget debits={dashboardSummary.upcoming_debits} />
    case 'alarms':
      return <AlarmsListWidget />
    case 'balance_by_account':
      return <BalanceByAccountWidget />
    case 'connection_health':
      return <ConnectionHealthWidget />
  }
}

/**
 * 2x2 configurable Overview widget grid (plan §8 Phase 4). Each slot offers all 5 widget
 * types via "Change"; selection persists via versioned localStorage (useDashboardWidgets).
 * `recent_transactions` and `upcoming_debits` render inside a plain content wrapper (they
 * already bring their own Card via TransactionTable / are simple enough not to need one)
 * while the other three widgets — which are bare lists — get the shared Card chrome here.
 */
export function DashboardWidgetGrid({ dashboardSummary }: { dashboardSummary: DashboardSummary }) {
  const { slots, setSlot } = useDashboardWidgets()

  return (
    <div className="grid gap-6 md:grid-cols-2">
      {slots.map((type, index) => (
        <Card key={index} className="flex flex-col">
          <CardHeader className="flex-row items-center justify-between space-y-0">
            <CardTitle>{WIDGET_LABELS[type]}</CardTitle>
            <WidgetPicker value={type} onChange={(next) => setSlot(index, next)} />
          </CardHeader>
          <CardContent className="flex-1 p-0">
            <WidgetSlotContent type={type} dashboardSummary={dashboardSummary} />
          </CardContent>
        </Card>
      ))}
    </div>
  )
}

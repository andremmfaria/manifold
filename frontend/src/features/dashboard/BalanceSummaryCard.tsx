import { DollarSign } from 'lucide-react'
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card'
import type { DashboardSummaryTotalBalance } from '@/generated/models'

function formatDecimal(value: string): string {
  const parsed = parseFloat(value)
  if (Number.isNaN(parsed)) return value
  return parsed.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

/**
 * R-c (plan §8 Phase D / Phase G task 4): `totalBalance` is a real balance figure, not the
 * `accounts_total` COUNT this card used to (mis-)render with a `$` prefix, per
 * `generated/models/dashboardSummary.ts`'s own doc comment on that bug. The contract has no FX
 * conversion (§10 Out of Scope): a single-currency caller gets one decimal string with NO
 * currency code attached; a mixed-currency caller gets a `{currency: amount}` map instead of one
 * converted total — both rendered here, neither silently coerced into a fake single figure.
 */
export function BalanceSummaryCard({
  totalBalance,
  accountsTotal,
}: {
  totalBalance: DashboardSummaryTotalBalance
  accountsTotal: number
}) {
  const isSingleCurrency = typeof totalBalance === 'string'

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2 text-muted-foreground">
          <DollarSign className="h-4 w-4" />
          <CardTitle>Total Balance</CardTitle>
        </div>
      </CardHeader>
      <CardContent>
        {isSingleCurrency ? (
          <span className="text-4xl font-bold tracking-tight text-foreground">
            {formatDecimal(totalBalance)}
          </span>
        ) : (
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            {Object.entries(totalBalance).map(([currency, amount]) => (
              <span key={currency} className="text-2xl font-bold tracking-tight text-foreground">
                {formatDecimal(String(amount))}{' '}
                <span className="text-sm font-medium text-muted-foreground">{currency}</span>
              </span>
            ))}
          </div>
        )}
        <p className="mt-1 text-xs text-muted-foreground">
          Across {accountsTotal} account{accountsTotal === 1 ? '' : 's'}
        </p>
      </CardContent>
    </Card>
  )
}

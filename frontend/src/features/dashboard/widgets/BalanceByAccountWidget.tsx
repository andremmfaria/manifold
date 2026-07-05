import { Landmark } from 'lucide-react'
import { Link } from '@tanstack/react-router'
import { useAccounts } from '@/features/accounts/useAccounts'
import { Skeleton } from '@/components/ui/skeleton'

// Widget-to-endpoint mapping (plan §8 Phase 4, R-b/B-2): Balance by account widget -> per-account
// balance fan-out (interim until §9 Phase I item 11's aggregate endpoint lands). In practice
// `/accounts` already returns each account's `current_balance` in one call (see api/accounts.ts
// `Account`), so no additional per-account requests are needed today — this widget just renders
// that field. Kept as a thin, swappable widget so wiring in I.11's aggregate endpoint later is a
// data-source change only, not a UI rewrite.

// Design-brief.md §8: two decimals, currency symbol before the amount, true minus (U+2212).
function formatBalance(value: number, currency: string | null): string {
  const abs = Math.abs(value)
  const sign = value < 0 ? '−' : ''
  try {
    const formatted = new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: currency ?? 'USD',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(abs)
    return `${sign}${formatted}`
  } catch {
    const plain = abs.toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })
    return `${sign}${plain}${currency ? ` ${currency}` : ''}`
  }
}

export function BalanceByAccountWidget() {
  const { data, isLoading } = useAccounts()
  const accounts = data ?? []

  if (isLoading) {
    return (
      <div className="space-y-2 p-4">
        <Skeleton className="h-8 w-full" />
        <Skeleton className="h-8 w-full" />
      </div>
    )
  }

  if (accounts.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 py-8 text-center">
        <Landmark className="h-8 w-8 text-muted-foreground/30" />
        <p className="text-sm text-muted-foreground">No accounts yet.</p>
      </div>
    )
  }

  return (
    <div className="divide-y divide-border">
      {accounts.slice(0, 8).map((account) => {
        const balance = account.current_balance != null ? parseFloat(account.current_balance) : null
        return (
          <Link
            key={account.id}
            to="/accounts/$accountId"
            params={{ accountId: account.id }}
            className="flex items-center justify-between gap-3 p-3 outline-none hover:bg-accent focus-visible:bg-accent"
          >
            <span className="truncate text-sm font-medium text-foreground">
              {account.display_name || account.account_type.replace(/_/g, ' ')}
            </span>
            <span
              className={`shrink-0 font-mono text-sm tabular-nums ${
                balance != null && balance < 0 ? 'text-destructive' : 'text-primary'
              }`}
            >
              {balance != null ? formatBalance(balance, account.balance_currency ?? null) : '—'}
            </span>
          </Link>
        )
      })}
    </div>
  )
}

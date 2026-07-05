import { useEffect, useMemo, useState } from 'react'
import { createRoute, redirect } from '@tanstack/react-router'
import { AppShell } from '@/components/layout/AppShell'
import type { AuthContextValue } from '@/features/auth/AuthProvider'
import { TransactionFilters, type Direction } from '@/features/transactions/TransactionFilters'
import { TransactionTable } from '@/features/transactions/TransactionTable'
import { useTransactions } from '@/features/transactions/useTransactions'
import { lastNDays } from '@/components/DateRangeFilter'
import type { Transaction } from '@/generated/models'
import { rootRoute } from '../__root'

export const transactionsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/transactions',
  beforeLoad: ({
    context,
    location,
  }: {
    context: { auth: AuthContextValue }
    location: { href: string }
  }) => {
    if (!context.auth.isAuthenticated)
      throw redirect({ to: '/login', search: { redirect: location.href } })
  },
  component: TransactionsPage,
})

// `direction` (in/out by amount sign) has no server-side equivalent in the contract — kept as a
// client-side post-filter over the already server-filtered page.
function matchesDirection(tx: Transaction, direction: Direction): boolean {
  if (direction === 'all') return true
  const amount = tx.amount != null ? parseFloat(tx.amount) : null
  if (amount == null || Number.isNaN(amount)) return false
  return direction === 'in' ? amount >= 0 : amount < 0
}

/** Debounces a value so the search param doesn't fire a request on every keystroke. */
function useDebounced<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), delayMs)
    return () => clearTimeout(id)
  }, [value, delayMs])
  return debounced
}

function TransactionsPage() {
  const [accountId, setAccountId] = useState('')
  const [range, setRange] = useState(() => lastNDays(30))
  const [currency, setCurrency] = useState('__all__')
  const [status, setStatus] = useState('__all__')
  const [direction, setDirection] = useState<Direction>('all')
  const [search, setSearch] = useState('')
  const debouncedSearch = useDebounced(search, 300)

  // R-b (plan §8 Phase D / Phase G task 4): account_id/status/currency/search/from/to are now
  // ALL real server-side filters (see backend-node/src/handlers/transactions.ts) -- pushed down
  // instead of the old client-side post-filter over an unfiltered fetch.
  const { data: transactions = [] } = useTransactions({
    account_id: accountId || undefined,
    status: status === '__all__' ? undefined : status,
    currency: currency === '__all__' ? undefined : currency,
    search: debouncedSearch || undefined,
    from: range.from || undefined,
    to: range.to || undefined,
  })

  // Option lists are derived from a separate, broader fetch (account_id only) so selecting a
  // currency/status doesn't shrink the other filter's own dropdown options.
  const { data: allForAccount = [] } = useTransactions({ account_id: accountId || undefined })
  const currencyOptions = useMemo(
    () => Array.from(new Set(allForAccount.map((tx) => tx.currency).filter(Boolean))).sort(),
    [allForAccount],
  ) as string[]
  const statusOptions = useMemo(
    () => Array.from(new Set(allForAccount.map((tx) => tx.status).filter(Boolean))).sort(),
    [allForAccount],
  ) as string[]

  const filtered = useMemo(
    () => transactions.filter((tx) => matchesDirection(tx, direction)),
    [transactions, direction],
  )

  return (
    <AppShell>
      <div className="space-y-6 p-6 max-w-7xl mx-auto">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">Transactions</h1>
          <p className="mt-1 text-muted-foreground">Filterable canonical transaction feed.</p>
        </div>
        <TransactionFilters
          accountId={accountId}
          onChange={setAccountId}
          range={range}
          onRangeChange={setRange}
          currency={currency}
          onCurrencyChange={setCurrency}
          currencyOptions={currencyOptions}
          status={status}
          onStatusChange={setStatus}
          statusOptions={statusOptions}
          direction={direction}
          onDirectionChange={setDirection}
          search={search}
          onSearchChange={setSearch}
        />
        <TransactionTable items={filtered} />
      </div>
    </AppShell>
  )
}

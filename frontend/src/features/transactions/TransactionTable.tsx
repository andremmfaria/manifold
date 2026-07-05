import { useState } from 'react'
import type { ColumnDef } from '@tanstack/react-table'
import { Link } from '@tanstack/react-router'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { Card, CardTitle, CardContent } from '@/components/ui/card'
import { DataTable } from '@/components/ui/data-table'
import type { Transaction } from '@/generated/models'

// Design-brief.md §8: two decimals always, currency symbol immediately
// before the amount (no space), true minus U+2212 for negatives (not the
// ASCII hyphen Intl would otherwise render).
function formatAmount(value: number, currency: string | null): string {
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
    // Provider-supplied currency code isn't a valid ISO 4217 code Intl
    // recognizes — fall back to a plain decimal + code suffix.
    const plain = abs.toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })
    return `${sign}${plain}${currency ? ` ${currency}` : ''}`
  }
}

function AmountCell({ amount, currency }: { amount: string | null; currency: string | null }) {
  if (!amount) return <span className="text-muted-foreground">—</span>
  const value = parseFloat(amount)
  const isNegative = value < 0
  return (
    <span
      className={`text-sm font-mono tabular-nums ${isNegative ? 'text-destructive' : 'text-primary'}`}
    >
      {formatAmount(value, currency)}
    </span>
  )
}

function buildColumns(expandedId: string | null): ColumnDef<Transaction, unknown>[] {
  return [
  {
    id: 'expand',
    meta: { label: '' },
    header: '',
    cell: ({ row }) => {
      const isExpanded = expandedId === row.original.id
      return isExpanded ? (
        <ChevronDown className="h-4 w-4 text-muted-foreground" />
      ) : (
        <ChevronRight className="h-4 w-4 text-muted-foreground" />
      )
    },
  },
  {
    id: 'date',
    accessorKey: 'transaction_date',
    meta: { label: 'Date' },
    header: 'Date',
    cell: ({ row }) => (
      <span className="text-muted-foreground">{row.original.transaction_date || '—'}</span>
    ),
  },
  {
    id: 'account',
    accessorKey: 'account_id',
    meta: { label: 'Account' },
    header: 'Account',
    cell: ({ row }) => {
      const { account_id, account_display_name } = row.original
      if (!account_id) return <span className="text-muted-foreground">—</span>
      const label = account_display_name || account_id
      const isRawId = !account_display_name
      return (
        <Link
          to="/accounts/$accountId"
          params={{ accountId: account_id }}
          className="rounded-sm outline-none hover:underline focus-visible:underline focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className={isRawId ? 'font-mono text-xs' : 'font-medium'}>{label}</span>
        </Link>
      )
    },
  },
  {
    id: 'description',
    accessorKey: 'description',
    meta: { label: 'Description' },
    header: 'Description',
    cell: ({ row }) => (
      <span className="font-medium text-foreground">{row.original.description || '—'}</span>
    ),
  },
  {
    id: 'merchant',
    accessorKey: 'merchant_name',
    meta: { label: 'Merchant' },
    header: 'Merchant',
    cell: ({ row }) => (
      <span className="text-muted-foreground">{row.original.merchant_name || '—'}</span>
    ),
  },
  {
    id: 'amount',
    accessorKey: 'amount',
    meta: { label: 'Amount' },
    header: () => <div className="text-right">Amount</div>,
    cell: ({ row }) => (
      <div className="text-right">
        <AmountCell amount={row.original.amount ?? null} currency={row.original.currency ?? null} />
      </div>
    ),
  },
  ]
}

/**
 * Expandable row (Phase G task 4 fix — no dedicated inline sub-row support in the shared
 * `DataTable` component, so "expand" surfaces a details panel below the table for whichever
 * transaction was last clicked, rather than literally nesting a row underneath it).
 *
 * `raw_payload` (item 2b, plan §9 OPEN ITEMS): now exposed by the contract + handler
 * (`api/src/models/transactions.tsp`, `backend/src/handlers/transactions.ts`) -- rendered here
 * as pretty-printed JSON, the same "opaque passthrough" treatment as any other provider-shaped
 * blob this app displays verbatim rather than trying to interpret.
 */
function TransactionDetails({ tx }: { tx: Transaction }) {
  const fields: [string, string][] = [
    ['Provider transaction ID', tx.provider_transaction_id ?? '—'],
    ['Category', tx.transaction_category ?? '—'],
    ['Merchant category', tx.merchant_category ?? '—'],
    ['Settled date', tx.settled_date ?? '—'],
    ['Running balance', tx.running_balance ?? '—'],
    ['Recurring candidate', tx.is_recurring_candidate ? 'Yes' : 'No'],
    ['Recurrence profile', tx.recurrence_profile_id ?? '—'],
    ['Created', new Date(tx.created_at).toLocaleString()],
  ]
  return (
    <div className="border-t border-border bg-muted/30 p-4">
      <dl className="grid grid-cols-2 gap-x-6 gap-y-1.5 text-sm sm:grid-cols-4">
        {fields.map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="text-foreground">{value}</dd>
          </div>
        ))}
      </dl>
      <div className="mt-3">
        <p className="text-xs text-muted-foreground">Raw provider payload</p>
        {tx.raw_payload ? (
          <pre className="mt-1 max-h-64 overflow-auto rounded-md bg-background p-2 text-xs text-foreground">
            {JSON.stringify(tx.raw_payload, null, 2)}
          </pre>
        ) : (
          <p className="mt-1 text-xs text-muted-foreground">None recorded for this transaction.</p>
        )}
      </div>
    </div>
  )
}

export function TransactionTable({ items }: { items: Transaction[] }) {
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const columns = buildColumns(expandedId)
  const expanded = items.find((tx) => tx.id === expandedId) ?? null

  return (
    <Card>
      <CardContent className="p-4">
        <DataTable
          columns={columns}
          data={items}
          emptyMessage="No transactions found."
          storageKey="tx-table"
          toolbar={<CardTitle>Transactions</CardTitle>}
          onRowClick={(row) => setExpandedId((current) => (current === row.id ? null : row.id))}
        />
        {expanded && <TransactionDetails tx={expanded} />}
      </CardContent>
    </Card>
  )
}

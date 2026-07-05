import { Info, Search } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Card, CardContent } from '@/components/ui/card'
import { DateRangeFilter, type DateRange } from '@/components/DateRangeFilter'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

export type Direction = 'all' | 'in' | 'out'

type Props = {
  accountId: string
  onChange: (next: string) => void
  range: DateRange
  onRangeChange: (next: DateRange) => void
  currency: string
  onCurrencyChange: (next: string) => void
  currencyOptions: string[]
  status: string
  onStatusChange: (next: string) => void
  statusOptions: string[]
  direction: Direction
  onDirectionChange: (next: Direction) => void
  search: string
  onSearchChange: (next: string) => void
}

export function TransactionFilters({
  accountId,
  onChange,
  range,
  onRangeChange,
  currency,
  onCurrencyChange,
  currencyOptions,
  status,
  onStatusChange,
  statusOptions,
  direction,
  onDirectionChange,
  search,
  onSearchChange,
}: Props) {
  return (
    <Card>
      <CardContent className="space-y-3 pt-4 pb-4">
        <div className="flex flex-wrap items-end gap-3">
          <Tabs value={direction} onValueChange={(v) => onDirectionChange(v as Direction)}>
            <TabsList>
              <TabsTrigger value="all">All</TabsTrigger>
              <TabsTrigger value="in">In</TabsTrigger>
              <TabsTrigger value="out">Out</TabsTrigger>
            </TabsList>
          </Tabs>
          <div className="relative min-w-48 flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              className="pl-8"
              value={search}
              onChange={(event) => onSearchChange(event.target.value)}
              placeholder="Search description or merchant…"
            />
          </div>
          <Input
            className="w-56"
            defaultValue={accountId}
            onChange={(event) => onChange(event.target.value)}
            placeholder="Filter by account ID…"
          />
          <Select value={currency} onValueChange={onCurrencyChange}>
            <SelectTrigger className="w-40">
              <SelectValue placeholder="Currency" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__all__">All currencies</SelectItem>
              {currencyOptions.map((c) => (
                <SelectItem key={c} value={c}>
                  {c}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={status} onValueChange={onStatusChange}>
            <SelectTrigger className="w-40">
              <SelectValue placeholder="Status" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__all__">All statuses</SelectItem>
              {statusOptions.map((s) => (
                <SelectItem key={s} value={s}>
                  {s}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <DateRangeFilter range={range} onChange={onRangeChange} idPrefix="tx" />
        </div>

        {/* Phase G task 4 (R-b) re-point: account_id/status/currency/search/from-to are all real
            server-side filters against backend-node now (see useTransactions.ts). Only
            `direction` (in/out by amount sign) has no server-side equivalent in the contract and
            stays a client-side post-filter over the server-filtered page. */}
        <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          Account, status, currency, search, and date range are all applied on the server.
          Direction (in/out) is applied to the loaded results.
        </p>
      </CardContent>
    </Card>
  )
}

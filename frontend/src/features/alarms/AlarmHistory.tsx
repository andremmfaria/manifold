import type { ColumnDef } from '@tanstack/react-table'
import { useGetAlarmHistory } from '@/generated/alarms/alarms'
import type { AlarmEvaluationHistoryItem } from '@/generated/models'
import { AlarmStateBadge } from './AlarmStateBadge'
import { Badge } from '@/components/ui/badge'
import { DataTable } from '@/components/ui/data-table'

const columns: ColumnDef<AlarmEvaluationHistoryItem, unknown>[] = [
  {
    id: 'evaluated_at',
    accessorKey: 'evaluated_at',
    meta: { label: 'Evaluated At' },
    header: 'Evaluated At',
    cell: ({ row }) => (
      <span className="text-foreground">
        {new Date(row.original.evaluated_at).toLocaleString()}
      </span>
    ),
  },
  {
    id: 'result',
    accessorKey: 'result',
    meta: { label: 'Result' },
    header: 'Result',
    cell: ({ row }) => (
      // `result` is a boolean (matched the condition or not) -- not the string 'PASS' the old
      // hand-written code compared against (a silent always-false bug against the real
      // contract, see generated/models/alarmEvaluationHistoryItem.ts).
      <Badge
        variant={row.original.result ? 'outline' : 'destructive'}
        className={row.original.result ? 'border-primary/50 bg-primary/10 text-primary' : undefined}
      >
        {row.original.result ? 'PASS' : 'FAIL'}
      </Badge>
    ),
  },
  {
    id: 'state_transition',
    accessorKey: 'previous_state',
    meta: { label: 'State Transition' },
    header: 'State Transition',
    cell: ({ row }) => (
      <div className="flex items-center gap-2">
        <AlarmStateBadge state={row.original.previous_state ?? 'ok'} />
        <span className="text-muted-foreground">→</span>
        <AlarmStateBadge state={row.original.new_state ?? 'ok'} />
      </div>
    ),
  },
  {
    id: 'explanation',
    accessorKey: 'explanation',
    meta: { label: 'Explanation' },
    header: 'Explanation',
    cell: ({ row }) => (
      <span className="text-muted-foreground">{row.original.explanation || '—'}</span>
    ),
  },
]

export function AlarmHistory({ alarmId }: { alarmId: string }) {
  const { data, isLoading } = useGetAlarmHistory(alarmId)
  const items = data?.status === 200 ? data.data.items : []

  if (isLoading) return <div className="text-sm text-muted-foreground">Loading history...</div>
  if (items.length === 0)
    return <div className="text-sm text-muted-foreground">No history available</div>

  return <DataTable columns={columns} data={items} storageKey="alarm-history" />
}

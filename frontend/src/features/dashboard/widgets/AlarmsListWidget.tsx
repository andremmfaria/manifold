import { Bell } from 'lucide-react'
import { Link } from '@tanstack/react-router'
import { AlarmStateBadge } from '@/features/alarms/AlarmStateBadge'
import { useAlarms } from '@/features/alarms/useAlarms'
import { Skeleton } from '@/components/ui/skeleton'

// Widget-to-endpoint mapping (plan §8 Phase 4, R-b/B-2): Alarms widget -> /alarms (firing/pending).
const RELEVANT_STATES = new Set(['firing', 'pending'])

export function AlarmsListWidget() {
  const { data, isLoading } = useAlarms()
  const alarms = (data ?? []).filter((a) => RELEVANT_STATES.has(a.state))

  if (isLoading) {
    return (
      <div className="space-y-2 p-4">
        <Skeleton className="h-8 w-full" />
        <Skeleton className="h-8 w-full" />
      </div>
    )
  }

  if (alarms.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 py-8 text-center">
        <Bell className="h-8 w-8 text-muted-foreground/30" />
        <p className="text-sm text-muted-foreground">No firing or pending alarms.</p>
      </div>
    )
  }

  return (
    <div className="divide-y divide-border">
      {alarms.slice(0, 8).map((alarm) => (
        <Link
          key={alarm.id}
          to="/alarms/$alarmId"
          params={{ alarmId: alarm.id }}
          className="flex items-center justify-between gap-3 p-3 outline-none hover:bg-accent focus-visible:bg-accent"
        >
          <span className="truncate text-sm font-medium text-foreground">{alarm.name}</span>
          <AlarmStateBadge state={alarm.state} />
        </Link>
      ))}
    </div>
  )
}

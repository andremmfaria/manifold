import { createRoute, redirect, useNavigate, useParams } from '@tanstack/react-router'
import { AppShell } from '@/components/layout/AppShell'
import type { AuthContextValue } from '@/features/auth/AuthProvider'
import { AlarmForm } from '@/features/alarms/AlarmForm'
import { useAlarm, useUpdateAlarm } from '@/features/alarms/useAlarms'
import { Skeleton } from '@/components/ui/skeleton'
import { rootRoute } from '../__root'

/**
 * Phase G task 4 fix: "alarm Edit-rule" was previously entirely unwired (no route, no button) --
 * `$alarmId.tsx` only offered mute/unmute. Shares `AlarmForm` with `new.tsx`, pre-filled from the
 * existing alarm (including the condition builder, via `engineConditionToBuilder`).
 */
export const alarmEditRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/alarms/$alarmId/edit',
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
  component: EditAlarmPage,
})

function EditAlarmPage() {
  const { alarmId } = useParams({ from: '/alarms/$alarmId/edit' })
  const navigate = useNavigate()
  const { data: alarm, isLoading } = useAlarm(alarmId)
  const { mutateAsync: updateAlarm, isPending } = useUpdateAlarm()

  if (isLoading) {
    return (
      <AppShell>
        <div className="space-y-6 p-6 max-w-3xl mx-auto">
          <Skeleton className="h-10 w-64" />
          <Skeleton className="h-96 rounded-xl" />
        </div>
      </AppShell>
    )
  }

  if (!alarm) {
    return (
      <AppShell>
        <div className="p-12 text-center text-destructive">Alarm not found</div>
      </AppShell>
    )
  }

  return (
    <AppShell>
      <div className="space-y-6 p-6 max-w-3xl mx-auto">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">Edit Alarm</h1>
          <p className="mt-1 text-muted-foreground">Update conditions for this alert.</p>
        </div>

        <AlarmForm
          initialAlarm={alarm}
          submitLabel="Save changes"
          pendingLabel="Saving..."
          isPending={isPending}
          onCancel={() => navigate({ to: '/alarms/$alarmId', params: { alarmId } })}
          onSubmit={async (payload) => {
            await updateAlarm({ id: alarmId, data: payload })
            navigate({ to: '/alarms/$alarmId', params: { alarmId } })
          }}
        />
      </div>
    </AppShell>
  )
}

import { createRoute, redirect, useNavigate } from '@tanstack/react-router'
import { AppShell } from '@/components/layout/AppShell'
import type { AuthContextValue } from '@/features/auth/AuthProvider'
import { AlarmForm } from '@/features/alarms/AlarmForm'
import { useCreateAlarm } from '@/features/alarms/useAlarms'
import { rootRoute } from '../__root'

export const alarmsNewRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/alarms/new',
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
  component: NewAlarmPage,
})

function NewAlarmPage() {
  const navigate = useNavigate()
  const { mutateAsync: createAlarm, isPending } = useCreateAlarm()

  return (
    <AppShell>
      <div className="space-y-6 p-6 max-w-3xl mx-auto">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">Create Alarm</h1>
          <p className="mt-1 text-muted-foreground">Define conditions for automated alerts.</p>
        </div>

        <AlarmForm
          submitLabel="Create Alarm"
          pendingLabel="Saving..."
          isPending={isPending}
          onCancel={() => navigate({ to: '/alarms' })}
          onSubmit={async (payload) => {
            await createAlarm(payload)
            navigate({ to: '/alarms' })
          }}
        />
      </div>
    </AppShell>
  )
}

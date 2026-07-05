import { useEffect, useState } from 'react'
import { createRoute, redirect } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { rootRoute } from '../../__root'
import { AppShell } from '@/components/layout/AppShell'
import { SettingsTabs } from '@/components/layout/SettingsTabs'
import { NotYetAvailableBanner } from '@/components/NotYetAvailable'
import type { AuthContextValue } from '@/features/auth/AuthProvider'
import {
  useGetNotificationPreferences,
  useUpdateNotificationPreferences,
  getGetNotificationPreferencesQueryKey,
} from '@/generated/notification-preferences/notification-preferences'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Button } from '@/components/ui/button'

export const settingsPersonalNotificationsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings/personal/notifications',
  beforeLoad: ({
    context,
    location,
  }: {
    context: { auth: AuthContextValue }
    location: { href: string }
  }) => {
    if (!context.auth.isAuthenticated)
      throw redirect({ to: '/login', search: { redirect: location.href } })
    if (context.auth.mustChangePassword) throw redirect({ to: '/change-password' })
  },
  component: NotificationsTabPage,
})

const TOGGLES = [
  { key: 'alarmFires', bodyKey: 'alarm_fires', label: 'Alarm fires', description: 'When an alarm you can see fires.' },
  {
    key: 'largeTransaction',
    bodyKey: 'large_transaction',
    label: 'Large transactions',
    description: 'When an unusually large transaction is detected.',
  },
  { key: 'syncFailures', bodyKey: 'sync_failures', label: 'Sync failures', description: 'When a connection sync fails.' },
  {
    key: 'weeklySummary',
    bodyKey: 'weekly_summary',
    label: 'Weekly summary',
    description: 'A weekly digest of activity across your accounts.',
  },
  {
    key: 'securityAlerts',
    bodyKey: 'security_alerts',
    label: 'Security alerts',
    description: 'New sign-ins, password changes, and other account security events.',
  },
] as const

type ToggleState = Record<(typeof TOGGLES)[number]['key'], boolean>

const DEFAULT_STATE: ToggleState = {
  alarmFires: true,
  largeTransaction: true,
  syncFailures: true,
  weeklySummary: false,
  securityAlerts: true,
}

function NotificationsTabPage() {
  const queryClient = useQueryClient()
  const { data: result, isLoading } = useGetNotificationPreferences()
  const preferences = result?.status === 200 ? result.data : undefined

  const [state, setState] = useState<ToggleState>(DEFAULT_STATE)
  const [hydrated, setHydrated] = useState(false)

  useEffect(() => {
    if (preferences && !hydrated) {
      setState({
        alarmFires: preferences.alarm_fires,
        largeTransaction: preferences.large_transaction,
        syncFailures: preferences.sync_failures,
        weeklySummary: preferences.weekly_summary,
        securityAlerts: preferences.security_alerts,
      })
      setHydrated(true)
    }
  }, [preferences, hydrated])

  const saveMutation = useUpdateNotificationPreferences({
    mutation: {
      onSuccess: (res) => {
        if (res.status === 200) {
          toast.success('Notification preferences saved')
          queryClient.invalidateQueries({ queryKey: getGetNotificationPreferencesQueryKey() })
        } else {
          toast.error('Failed to save notification preferences')
        }
      },
      onError: () => toast.error('Failed to save notification preferences'),
    },
  })

  function handleSave(e: React.FormEvent) {
    e.preventDefault()
    saveMutation.mutate({
      data: {
        alarm_fires: state.alarmFires,
        large_transaction: state.largeTransaction,
        sync_failures: state.syncFailures,
        weekly_summary: state.weeklySummary,
        security_alerts: state.securityAlerts,
      },
    })
  }

  return (
    <AppShell>
      <div className="p-6 max-w-2xl mx-auto space-y-8">
        <div>
          <h2 className="text-2xl font-semibold tracking-tight text-foreground">Settings</h2>
          <p className="mt-1 text-muted-foreground">Manage your personal account settings.</p>
        </div>
        <SettingsTabs section="personal" />

        <div>
          <h2 className="text-2xl font-semibold tracking-tight text-foreground">Notifications</h2>
          <p className="mt-1 text-muted-foreground">
            Choose which events reach you. Notifier channels themselves (email/Slack/webhook) are
            configured under Notifiers.
          </p>
        </div>

        <NotYetAvailableBanner phaseRef="Phase I.3">
          These toggles are stored and shown back to you here, but the dispatcher doesn't
          consult them yet — every notification still sends regardless of these settings.
        </NotYetAvailableBanner>

        <Card>
          <CardHeader className="border-b">
            <CardTitle>Notification preferences</CardTitle>
          </CardHeader>
          <CardContent className="pt-6">
            {isLoading ? (
              <p className="text-muted-foreground">Loading…</p>
            ) : (
              <form onSubmit={handleSave} className="space-y-4">
                {TOGGLES.map((t) => (
                  <label key={t.key} className="flex items-start gap-3">
                    <Checkbox
                      checked={state[t.key]}
                      onCheckedChange={(v) =>
                        setState((prev) => ({ ...prev, [t.key]: v === true }))
                      }
                      className="mt-0.5"
                    />
                    <span>
                      <Label className="font-normal cursor-pointer">{t.label}</Label>
                      <p className="text-xs text-muted-foreground">{t.description}</p>
                    </span>
                  </label>
                ))}
                <div className="pt-2">
                  <Button type="submit" disabled={saveMutation.isPending}>
                    {saveMutation.isPending ? 'Saving…' : 'Save changes'}
                  </Button>
                </div>
              </form>
            )}
          </CardContent>
        </Card>
      </div>
    </AppShell>
  )
}

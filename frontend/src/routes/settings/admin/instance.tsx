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
  useGetInstanceSettings,
  useUpdateInstanceSettings,
  getGetInstanceSettingsQueryKey,
} from '@/generated/instance-settings/instance-settings'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Button } from '@/components/ui/button'

export const settingsAdminInstanceRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings/admin/instance',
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
    if (!context.auth.isSuperadmin) throw redirect({ to: '/settings/personal' })
  },
  component: InstanceTabPage,
})

function InstanceTabPage() {
  const queryClient = useQueryClient()
  const { data: result, isLoading } = useGetInstanceSettings()
  const settings = result?.status === 200 ? result.data : undefined

  const [name, setName] = useState('')
  const [timezone, setTimezone] = useState('')
  const [retentionDays, setRetentionDays] = useState('')
  const [hydrated, setHydrated] = useState(false)

  useEffect(() => {
    if (settings && !hydrated) {
      setName(settings.name)
      setTimezone(settings.timezone)
      setRetentionDays(String(settings.retention_days))
      setHydrated(true)
    }
  }, [settings, hydrated])

  const saveMutation = useUpdateInstanceSettings({
    mutation: {
      onSuccess: (res) => {
        if (res.status === 200) {
          toast.success('Instance settings saved')
          queryClient.invalidateQueries({ queryKey: getGetInstanceSettingsQueryKey() })
        } else {
          toast.error('Failed to save instance settings')
        }
      },
      onError: () => toast.error('Failed to save instance settings'),
    },
  })

  function handleSave(e: React.FormEvent) {
    e.preventDefault()
    const days = Number(retentionDays)
    if (!Number.isInteger(days) || days < 1) {
      toast.error('Retention days must be a whole number of at least 1')
      return
    }
    saveMutation.mutate({ data: { name, timezone, retention_days: days } })
  }

  return (
    <AppShell>
      <div className="p-6 max-w-2xl mx-auto space-y-8">
        <div>
          <h2 className="text-2xl font-semibold tracking-tight text-foreground">Settings</h2>
          <p className="mt-1 text-muted-foreground">
            Instance-wide administration (Superadmin only).
          </p>
        </div>
        <SettingsTabs section="admin" />

        <div>
          <h2 className="text-2xl font-semibold tracking-tight text-foreground">Instance</h2>
          <p className="mt-1 text-muted-foreground">Name, timezone, and data retention.</p>
        </div>

        <NotYetAvailableBanner phaseRef="Phase I.7">
          Retention days is stored here for reference, but the data-retention job still runs on
          its own separate, fixed configuration — changing this value doesn't yet change what the
          job actually deletes.
        </NotYetAvailableBanner>

        <Card>
          <CardHeader className="border-b">
            <CardTitle>Instance settings</CardTitle>
          </CardHeader>
          <CardContent className="pt-6">
            {isLoading ? (
              <p className="text-muted-foreground">Loading…</p>
            ) : (
              <form onSubmit={handleSave} className="space-y-4">
                <div className="space-y-1.5">
                  <Label htmlFor="instance-name">Name</Label>
                  <Input id="instance-name" value={name} onChange={(e) => setName(e.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="instance-timezone">Timezone (IANA)</Label>
                  <Input
                    id="instance-timezone"
                    value={timezone}
                    onChange={(e) => setTimezone(e.target.value)}
                    placeholder="e.g. UTC, Europe/London"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="retention-days">Retention (days)</Label>
                  <Input
                    id="retention-days"
                    type="number"
                    min={1}
                    value={retentionDays}
                    onChange={(e) => setRetentionDays(e.target.value)}
                  />
                </div>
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

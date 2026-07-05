import { createRoute, redirect } from '@tanstack/react-router'
import { rootRoute } from '../__root'
import { AppShell } from '@/components/layout/AppShell'
import { SettingsTabs } from '@/components/layout/SettingsTabs'
import { NotYetAvailableBanner } from '@/components/NotYetAvailable'
import type { AuthContextValue } from '@/features/auth/AuthProvider'
import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { toast } from 'sonner'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Button } from '@/components/ui/button'
import {
  useGetSessionSettings,
  useUpdateSessionSettings,
  getGetSessionSettingsQueryKey,
} from '@/generated/session-settings/session-settings'

// Moved from the old standalone `/settings/security` route into the Admin > Security policy
// tab (plan §8 Phase 4 item 4, C-12). This existing idle-timeout control is kept fully
// functional; broader policy controls (password rules, lockout, MFA enforcement) are still a
// stub cross-referencing Phase I.8.
export const settingsSecurityRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings/admin/security-policy',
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
    if (context.auth.role !== 'superadmin') throw redirect({ to: '/settings/personal' })
  },
  component: SecuritySettingsPage,
})

// Server validates 600..28800 seconds (10..480 minutes).
const MIN_MINUTES = 10
const MAX_MINUTES = 480

function SecuritySettingsPage() {
  const queryClient = useQueryClient()

  const { data: settingsResult, isLoading } = useGetSessionSettings()
  const settings = settingsResult?.status === 200 ? settingsResult.data : undefined

  // Local state in minutes — convert to/from seconds at the boundary.
  const [minutes, setMinutes] = useState<string>('')
  const [hydrated, setHydrated] = useState(false)

  if (settings && !hydrated) {
    setMinutes(String(Math.round(settings.idle_ttl_seconds / 60)))
    setHydrated(true)
  }

  const [validationError, setValidationError] = useState<string | null>(null)

  const saveMutation = useUpdateSessionSettings({
    mutation: {
      onSuccess: (result) => {
        if (result.status === 200) {
          toast.success('Session settings saved')
          queryClient.invalidateQueries({ queryKey: getGetSessionSettingsQueryKey() })
          setHydrated(false)
        } else if (result.status === 422) {
          toast.error('Invalid value — must be between 10 and 480 minutes')
        } else {
          toast.error('Failed to save session settings')
        }
      },
      onError: () => {
        toast.error('Failed to save session settings')
      },
    },
  })

  function handleSave(e: React.FormEvent) {
    e.preventDefault()
    const val = Number(minutes)
    if (!Number.isInteger(val) || val < MIN_MINUTES || val > MAX_MINUTES) {
      setValidationError(`Must be a whole number between ${MIN_MINUTES} and ${MAX_MINUTES} minutes`)
      return
    }
    setValidationError(null)
    saveMutation.mutate({ data: { idle_ttl_seconds: val * 60 } })
  }

  if (isLoading) {
    return (
      <AppShell>
        <div className="p-6 max-w-2xl mx-auto">
          <p className="text-muted-foreground">Loading security settings…</p>
        </div>
      </AppShell>
    )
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
          <h2 className="text-2xl font-semibold tracking-tight text-foreground">Security policy</h2>
          <p className="mt-1 text-muted-foreground">
            Configure session security policies (Superadmin only).
          </p>
        </div>

        <NotYetAvailableBanner phaseRef="Phase I.8">
          Only idle-session timeout is configurable today. Broader policy controls (password rules,
          lockout thresholds, MFA enforcement) are coming.
        </NotYetAvailableBanner>

        <Card>
          <CardHeader className="border-b">
            <CardTitle>Idle session timeout</CardTitle>
          </CardHeader>
          <CardContent className="pt-6">
            <form onSubmit={handleSave} className="space-y-6">
              <div className="space-y-1.5">
                <Label htmlFor="idle-timeout">Timeout (minutes)</Label>
                <Input
                  id="idle-timeout"
                  type="number"
                  min={MIN_MINUTES}
                  max={MAX_MINUTES}
                  value={minutes}
                  onChange={(e) => {
                    setMinutes(e.target.value)
                    setValidationError(null)
                  }}
                  className="w-40"
                  aria-describedby="idle-timeout-hint"
                />
                {validationError && <p className="text-sm text-destructive">{validationError}</p>}
                <p id="idle-timeout-hint" className="text-sm text-muted-foreground">
                  Idle timeout — users are warned 60 seconds before disconnect and can extend by 10
                  minutes. Allowed range: {MIN_MINUTES}–{MAX_MINUTES} minutes.
                </p>
              </div>

              <div className="pt-2">
                <Button type="submit" disabled={saveMutation.isPending}>
                  {saveMutation.isPending ? 'Saving…' : 'Save settings'}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      </div>
    </AppShell>
  )
}

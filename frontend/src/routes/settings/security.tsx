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
import { Checkbox } from '@/components/ui/checkbox'
import {
  useGetSessionSettings,
  useUpdateSessionSettings,
  getGetSessionSettingsQueryKey,
} from '@/generated/session-settings/session-settings'

// Moved from the old standalone `/settings/security` route into the Admin > Security policy
// tab (plan §8 Phase 4 item 4, C-12). This existing idle-timeout control is kept fully
// functional; Phase I.8 added the password/lockout policy config below (still config-only, not
// enforced anywhere -- see the banner). Per-user 2FA/passkey enrollment (Phase I.4) lives on the
// Personal > Security tab instead (`settings/sessions.tsx`) -- this is the instance-wide ADMIN
// policy page, not where an individual user manages their own 2nd factor.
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
    if (!context.auth.isSuperadmin) throw redirect({ to: '/settings/personal' })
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
  const [passwordMinLength, setPasswordMinLength] = useState('')
  const [passwordRequireUppercase, setPasswordRequireUppercase] = useState(false)
  const [passwordRequireNumber, setPasswordRequireNumber] = useState(false)
  const [lockoutThreshold, setLockoutThreshold] = useState('')
  const [lockoutDurationMinutes, setLockoutDurationMinutes] = useState('')
  const [hydrated, setHydrated] = useState(false)

  if (settings && !hydrated) {
    setMinutes(String(Math.round(settings.idle_ttl_seconds / 60)))
    setPasswordMinLength(String(settings.password_min_length))
    setPasswordRequireUppercase(settings.password_require_uppercase)
    setPasswordRequireNumber(settings.password_require_number)
    setLockoutThreshold(String(settings.lockout_threshold))
    setLockoutDurationMinutes(String(settings.lockout_duration_minutes))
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
          toast.error('Invalid value — check the ranges below')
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
      setValidationError(`Idle timeout must be a whole number between ${MIN_MINUTES} and ${MAX_MINUTES} minutes`)
      return
    }
    const minLength = Number(passwordMinLength)
    if (!Number.isInteger(minLength) || minLength < 4 || minLength > 128) {
      setValidationError('Password minimum length must be a whole number between 4 and 128')
      return
    }
    const threshold = Number(lockoutThreshold)
    if (!Number.isInteger(threshold) || threshold < 0) {
      setValidationError('Lockout threshold must be a whole number of at least 0')
      return
    }
    const lockoutMinutes = Number(lockoutDurationMinutes)
    if (!Number.isInteger(lockoutMinutes) || lockoutMinutes < 1) {
      setValidationError('Lockout duration must be a whole number of at least 1 minute')
      return
    }
    setValidationError(null)
    saveMutation.mutate({
      data: {
        idle_ttl_seconds: val * 60,
        password_min_length: minLength,
        password_require_uppercase: passwordRequireUppercase,
        password_require_number: passwordRequireNumber,
        lockout_threshold: threshold,
        lockout_duration_minutes: lockoutMinutes,
      },
    })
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
          Password rules and lockout thresholds below are enforced nowhere yet — no login,
          password-change, or user-creation path in this app currently checks them.
        </NotYetAvailableBanner>

        <form onSubmit={handleSave} className="space-y-8">
          <Card>
            <CardHeader className="border-b">
              <CardTitle>Idle session timeout</CardTitle>
            </CardHeader>
            <CardContent className="pt-6">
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
                <p id="idle-timeout-hint" className="text-sm text-muted-foreground">
                  Idle timeout — users are warned 60 seconds before disconnect and can extend by 10
                  minutes. Allowed range: {MIN_MINUTES}–{MAX_MINUTES} minutes.
                </p>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="border-b">
              <CardTitle>Password policy</CardTitle>
            </CardHeader>
            <CardContent className="pt-6 space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="password-min-length">Minimum length</Label>
                <Input
                  id="password-min-length"
                  type="number"
                  min={4}
                  max={128}
                  value={passwordMinLength}
                  onChange={(e) => {
                    setPasswordMinLength(e.target.value)
                    setValidationError(null)
                  }}
                  className="w-40"
                />
              </div>
              <label className="flex items-center gap-2">
                <Checkbox
                  checked={passwordRequireUppercase}
                  onCheckedChange={(v) => setPasswordRequireUppercase(v === true)}
                />
                <Label className="font-normal cursor-pointer">Require an uppercase letter</Label>
              </label>
              <label className="flex items-center gap-2">
                <Checkbox
                  checked={passwordRequireNumber}
                  onCheckedChange={(v) => setPasswordRequireNumber(v === true)}
                />
                <Label className="font-normal cursor-pointer">Require a number</Label>
              </label>
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <Label htmlFor="lockout-threshold">Lockout after (failed attempts)</Label>
                  <Input
                    id="lockout-threshold"
                    type="number"
                    min={0}
                    value={lockoutThreshold}
                    onChange={(e) => {
                      setLockoutThreshold(e.target.value)
                      setValidationError(null)
                    }}
                    aria-describedby="lockout-threshold-hint"
                  />
                  <p id="lockout-threshold-hint" className="text-xs text-muted-foreground">
                    0 disables lockout.
                  </p>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="lockout-duration">Lockout duration (minutes)</Label>
                  <Input
                    id="lockout-duration"
                    type="number"
                    min={1}
                    value={lockoutDurationMinutes}
                    onChange={(e) => {
                      setLockoutDurationMinutes(e.target.value)
                      setValidationError(null)
                    }}
                  />
                </div>
              </div>
            </CardContent>
          </Card>

          {validationError && <p className="text-sm text-destructive">{validationError}</p>}

          <div>
            <Button type="submit" disabled={saveMutation.isPending}>
              {saveMutation.isPending ? 'Saving…' : 'Save settings'}
            </Button>
          </div>
        </form>
      </div>
    </AppShell>
  )
}

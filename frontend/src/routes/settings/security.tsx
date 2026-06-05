import { createRoute, redirect } from '@tanstack/react-router'
import { rootRoute } from '../__root'
import { AppShell } from '@/components/layout/AppShell'
import type { AuthContextValue } from '@/features/auth/AuthProvider'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { toast } from 'sonner'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Button } from '@/components/ui/button'
import { getSessionSettings, updateSessionSettings } from '@/api/session'

export const settingsSecurityRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings/security',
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
    if (context.auth.role !== 'superadmin') throw redirect({ to: '/settings/access' })
  },
  component: SecuritySettingsPage,
})

// Server validates 600..28800 seconds (10..480 minutes).
const MIN_MINUTES = 10
const MAX_MINUTES = 480

function SecuritySettingsPage() {
  const queryClient = useQueryClient()

  const { data: settings, isLoading } = useQuery({
    queryKey: ['session-settings'],
    queryFn: getSessionSettings,
  })

  // Local state in minutes — convert to/from seconds at the boundary.
  const [minutes, setMinutes] = useState<string>('')
  const [hydrated, setHydrated] = useState(false)

  if (settings && !hydrated) {
    setMinutes(String(Math.round(settings.idle_ttl_seconds / 60)))
    setHydrated(true)
  }

  const [validationError, setValidationError] = useState<string | null>(null)

  const saveMutation = useMutation({
    mutationFn: (idle_ttl_seconds: number) => updateSessionSettings({ idle_ttl_seconds }),
    onSuccess: () => {
      toast.success('Session settings saved')
      queryClient.invalidateQueries({ queryKey: ['session-settings'] })
      setHydrated(false)
    },
    onError: (err: unknown) => {
      // Treat server 422 as a validation error surfaced to the user.
      const status = (err as { response?: { status?: number } })?.response?.status
      if (status === 422) {
        toast.error('Invalid value — must be between 10 and 480 minutes')
      } else {
        toast.error('Failed to save session settings')
      }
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
    saveMutation.mutate(val * 60)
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
          <h2 className="text-2xl font-semibold tracking-tight text-foreground">
            Security Settings
          </h2>
          <p className="mt-1 text-muted-foreground">
            Configure session security policies (Superadmin only).
          </p>
        </div>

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
                {validationError && (
                  <p className="text-sm text-destructive">{validationError}</p>
                )}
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

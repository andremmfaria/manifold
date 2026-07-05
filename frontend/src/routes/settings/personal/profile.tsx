import { useEffect, useState } from 'react'
import { createRoute, redirect } from '@tanstack/react-router'
import { toast } from 'sonner'
import { rootRoute } from '../../__root'
import { AppShell } from '@/components/layout/AppShell'
import { SettingsTabs } from '@/components/layout/SettingsTabs'
import { NotYetAvailableBanner } from '@/components/NotYetAvailable'
import type { AuthContextValue } from '@/features/auth/AuthProvider'
import { useAuth } from '@/features/auth/useAuth'
import { getMe, updateMe } from '@/generated/auth/auth'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Button } from '@/components/ui/button'

export const settingsPersonalProfileRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings/personal/profile',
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
  component: ProfileTabPage,
})

function ProfileTabPage() {
  const { refreshMe } = useAuth()
  const [loading, setLoading] = useState(true)
  const [firstName, setFirstName] = useState('')
  const [lastName, setLastName] = useState('')
  const [email, setEmail] = useState('')
  const [saving, setSaving] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      const result = await getMe()
      if (!cancelled && result.status === 200) {
        setFirstName(result.data.first_name ?? '')
        setLastName(result.data.last_name ?? '')
        setEmail(result.data.email ?? '')
        setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  async function handleSave(e: React.FormEvent) {
    e.preventDefault()
    setErrorMessage(null)
    setSaving(true)
    try {
      const result = await updateMe({
        first_name: firstName || null,
        last_name: lastName || null,
        email: email || null,
      })
      if (result.status === 200) {
        toast.success('Profile updated')
        await refreshMe()
      } else if (result.status === 409) {
        setErrorMessage('That email address is already in use by another account.')
      } else {
        setErrorMessage('Failed to update profile.')
      }
    } finally {
      setSaving(false)
    }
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
          <h2 className="text-2xl font-semibold tracking-tight text-foreground">Profile</h2>
          <p className="mt-1 text-muted-foreground">Your display name and contact details.</p>
        </div>

        <NotYetAvailableBanner phaseRef="Phase I.1">
          Avatar/photo upload isn't available yet — this codebase has no file/blob storage
          infrastructure to build it on. Name and email are fully editable below.
        </NotYetAvailableBanner>

        <Card>
          <CardHeader className="border-b">
            <CardTitle>Personal details</CardTitle>
          </CardHeader>
          <CardContent className="pt-6">
            {loading ? (
              <p className="text-muted-foreground">Loading…</p>
            ) : (
              <form onSubmit={handleSave} className="space-y-4">
                {errorMessage && (
                  <div className="rounded-lg bg-destructive/10 border border-destructive/20 p-3 text-sm text-destructive">
                    {errorMessage}
                  </div>
                )}
                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <Label htmlFor="first-name">First name</Label>
                    <Input
                      id="first-name"
                      value={firstName}
                      onChange={(e) => setFirstName(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="last-name">Last name</Label>
                    <Input
                      id="last-name"
                      value={lastName}
                      onChange={(e) => setLastName(e.target.value)}
                    />
                  </div>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="email">Email</Label>
                  <Input
                    id="email"
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                  />
                </div>
                <div className="pt-2">
                  <Button type="submit" disabled={saving}>
                    {saving ? 'Saving…' : 'Save changes'}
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

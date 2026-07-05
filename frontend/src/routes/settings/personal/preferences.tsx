import { createRoute, redirect } from '@tanstack/react-router'
import { rootRoute } from '../../__root'
import { AppShell } from '@/components/layout/AppShell'
import { SettingsTabs } from '@/components/layout/SettingsTabs'
import { NotYetAvailable } from '@/components/NotYetAvailable'
import type { AuthContextValue } from '@/features/auth/AuthProvider'

export const settingsPersonalPreferencesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings/personal/preferences',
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
  component: PreferencesTabPage,
})

function PreferencesTabPage() {
  return (
    <AppShell>
      <div className="p-6 max-w-4xl mx-auto space-y-6">
        <div>
          <h2 className="text-2xl font-semibold tracking-tight text-foreground">Settings</h2>
          <p className="mt-1 text-muted-foreground">Manage your personal account settings.</p>
        </div>
        <SettingsTabs section="personal" />
        <NotYetAvailable
          title="Preferences"
          description="Locale, number formatting, and default landing page preferences aren't available yet."
          phaseRef="Phase I.2"
        />
      </div>
    </AppShell>
  )
}

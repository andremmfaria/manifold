import { createRoute, redirect } from '@tanstack/react-router'
import { rootRoute } from '../../__root'
import { AppShell } from '@/components/layout/AppShell'
import { SettingsTabs } from '@/components/layout/SettingsTabs'
import { NotYetAvailable } from '@/components/NotYetAvailable'
import type { AuthContextValue } from '@/features/auth/AuthProvider'

export const settingsAdminProvidersRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings/admin/providers',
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
  component: ProvidersTabPage,
})

function ProvidersTabPage() {
  return (
    <AppShell>
      <div className="p-6 max-w-4xl mx-auto space-y-6">
        <div>
          <h2 className="text-2xl font-semibold tracking-tight text-foreground">Settings</h2>
          <p className="mt-1 text-muted-foreground">
            Instance-wide administration (Superadmin only).
          </p>
        </div>
        <SettingsTabs section="admin" />
        <NotYetAvailable
          title="Providers"
          description="Instance-wide provider configuration (which providers are enabled, and whether each is fully configured) isn't available yet. Users can still connect TrueLayer/JSON providers from Connections."
          phaseRef="Phase I.10"
        />
      </div>
    </AppShell>
  )
}

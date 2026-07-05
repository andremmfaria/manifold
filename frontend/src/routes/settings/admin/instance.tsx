import { createRoute, redirect } from '@tanstack/react-router'
import { rootRoute } from '../../__root'
import { AppShell } from '@/components/layout/AppShell'
import { SettingsTabs } from '@/components/layout/SettingsTabs'
import { NotYetAvailable } from '@/components/NotYetAvailable'
import type { AuthContextValue } from '@/features/auth/AuthProvider'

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
    if (context.auth.role !== 'superadmin') throw redirect({ to: '/settings/personal' })
  },
  component: InstanceTabPage,
})

function InstanceTabPage() {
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
          title="Instance"
          description="Instance-level configuration (build/version info, environment health) isn't available yet."
          phaseRef="Phase I.7"
        />
      </div>
    </AppShell>
  )
}

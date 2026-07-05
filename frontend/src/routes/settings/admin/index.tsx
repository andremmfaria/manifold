import { createRoute, redirect } from '@tanstack/react-router'
import { rootRoute } from '../../__root'
import type { AuthContextValue } from '@/features/auth/AuthProvider'
import { AppShell } from '@/components/layout/AppShell'

export const settingsAdminIndexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings/admin',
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
    throw redirect({ to: '/settings/admin/users' })
  },
  component: () => <AppShell />,
})

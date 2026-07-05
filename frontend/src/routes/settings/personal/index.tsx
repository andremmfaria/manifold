import { createRoute, redirect } from '@tanstack/react-router'
import { rootRoute } from '../../__root'
import type { AuthContextValue } from '@/features/auth/AuthProvider'
import { AppShell } from '@/components/layout/AppShell'

export const settingsPersonalIndexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings/personal',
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
    throw redirect({ to: '/settings/personal/profile' })
  },
  component: () => <AppShell />,
})

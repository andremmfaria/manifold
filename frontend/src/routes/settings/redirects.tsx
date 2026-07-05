import { createRoute, redirect } from '@tanstack/react-router'
import { rootRoute } from '../__root'
import { AppShell } from '@/components/layout/AppShell'
import type { AuthContextValue } from '@/features/auth/AuthProvider'

// Old pre-tab settings routes, kept alive as thin redirects into the new tabbed pages so
// existing bookmarks/links keep working (plan §8 Phase 4 item 4: "Keep old routes redirecting
// into tabs"). The real content for each now lives at the paths below (see access.tsx,
// sessions.tsx, security.tsx, users.tsx, email.tsx, which were repointed to those paths).

type Ctx = { context: { auth: AuthContextValue }; location: { href: string } }

function authGuard({ context, location }: Ctx): void {
  if (!context.auth.isAuthenticated)
    throw redirect({ to: '/login', search: { redirect: location.href } })
  if (context.auth.mustChangePassword) throw redirect({ to: '/change-password' })
}

export const settingsAccessRedirectRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings/access',
  beforeLoad: (opts: Ctx) => {
    authGuard(opts)
    throw redirect({ to: '/settings/personal/sharing' })
  },
  component: () => <AppShell />,
})

export const settingsSessionsRedirectRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings/sessions',
  beforeLoad: (opts: Ctx) => {
    authGuard(opts)
    throw redirect({ to: '/settings/personal/security' })
  },
  component: () => <AppShell />,
})

export const settingsUsersRedirectRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings/users',
  beforeLoad: (opts: Ctx) => {
    authGuard(opts)
    if (opts.context.auth.role !== 'superadmin') throw redirect({ to: '/settings/personal' })
    throw redirect({ to: '/settings/admin/users' })
  },
  component: () => <AppShell />,
})

export const settingsEmailRedirectRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings/email',
  beforeLoad: (opts: Ctx) => {
    authGuard(opts)
    if (opts.context.auth.role !== 'superadmin') throw redirect({ to: '/settings/personal' })
    throw redirect({ to: '/settings/admin/email' })
  },
  component: () => <AppShell />,
})

export const settingsSecurityRedirectRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings/security',
  beforeLoad: (opts: Ctx) => {
    authGuard(opts)
    if (opts.context.auth.role !== 'superadmin') throw redirect({ to: '/settings/personal' })
    throw redirect({ to: '/settings/admin/security-policy' })
  },
  component: () => <AppShell />,
})

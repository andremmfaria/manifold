import { createRoute, redirect } from '@tanstack/react-router'
import { rootRoute } from '../../__root'
import { AppShell } from '@/components/layout/AppShell'
import { SettingsTabs } from '@/components/layout/SettingsTabs'
import type { AuthContextValue } from '@/features/auth/AuthProvider'
import { useListProviders } from '@/generated/providers/providers'
import { Card, CardContent, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'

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
    if (!context.auth.isSuperadmin) throw redirect({ to: '/settings/personal' })
  },
  component: ProvidersTabPage,
})

function ProvidersTabPage() {
  const { data: result, isLoading } = useListProviders()
  const providers = result?.status === 200 ? result.data : []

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

        <div>
          <h2 className="text-2xl font-semibold tracking-tight text-foreground">Providers</h2>
          <p className="mt-1 text-muted-foreground">
            Providers available for connections, and whether each has its required credentials
            configured. Configuration itself is set via environment variables, not editable here.
          </p>
        </div>

        <Card>
          <CardContent className="p-4 space-y-3">
            <CardTitle className="text-base">Provider status</CardTitle>
            {isLoading ? (
              <div className="space-y-2">
                <Skeleton className="h-12 w-full" />
                <Skeleton className="h-12 w-full" />
              </div>
            ) : (
              <div className="divide-y divide-border rounded-lg border border-border">
                {providers.map((p) => (
                  <div key={p.provider_type} className="flex items-center justify-between p-3">
                    <div>
                      <p className="font-medium text-foreground">{p.display_name}</p>
                      <p className="text-xs text-muted-foreground">
                        auth: {p.auth_kind}
                        {p.supports_direct_debits && ' · direct debits'}
                        {p.supports_standing_orders && ' · standing orders'}
                        {p.supports_cards && ' · cards'}
                      </p>
                    </div>
                    <Badge variant={p.configured ? 'default' : 'outline'}>
                      {p.configured ? 'Configured' : 'Not configured'}
                    </Badge>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </AppShell>
  )
}

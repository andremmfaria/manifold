import { createRoute, redirect } from '@tanstack/react-router'
import { AppShell } from '@/components/layout/AppShell'
import type { AuthContextValue } from '@/features/auth/AuthProvider'
import { StandingOrderList } from '@/features/standing-orders/StandingOrderList'
import { useStandingOrders } from '@/features/standing-orders/useStandingOrders'
import { rootRoute } from '../__root'
import { Card, CardContent } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'

export const standingOrdersRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/standing-orders',
  beforeLoad: ({
    context,
    location,
  }: {
    context: { auth: AuthContextValue }
    location: { href: string }
  }) => {
    if (!context.auth.isAuthenticated)
      throw redirect({ to: '/login', search: { redirect: location.href } })
  },
  component: StandingOrdersPage,
})

function StandingOrdersPage() {
  const { data = [], isLoading } = useStandingOrders()

  return (
    <AppShell>
      <div className="space-y-6 p-6 max-w-7xl mx-auto">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">Standing Orders</h1>
          <p className="mt-1 text-muted-foreground">
            Scheduled recurring transfers across every account you can access.
          </p>
        </div>

        {isLoading ? (
          <div className="space-y-3">
            <Skeleton className="h-10 w-full rounded-lg" />
            <Skeleton className="h-10 w-full rounded-lg" />
            <Skeleton className="h-10 w-full rounded-lg" />
          </div>
        ) : data.length === 0 ? (
          <Card>
            <CardContent className="py-10 text-center text-muted-foreground text-sm">
              No standing orders found.
            </CardContent>
          </Card>
        ) : (
          <Card>
            <CardContent className="p-4">
              <StandingOrderList items={data} />
            </CardContent>
          </Card>
        )}
      </div>
    </AppShell>
  )
}

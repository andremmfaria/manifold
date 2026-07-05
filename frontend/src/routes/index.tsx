import { createRoute, redirect } from '@tanstack/react-router'
import { AppShell } from '@/components/layout/AppShell'
import type { AuthContextValue } from '@/features/auth/AuthProvider'
import { useAuth } from '@/features/auth/useAuth'
import { useGetDashboardSummary } from '@/generated/dashboard/dashboard'
import { rootRoute } from './__root'
import { Skeleton } from '@/components/ui/skeleton'

import { BalanceSummaryCard } from '@/features/dashboard/BalanceSummaryCard'
import { AlarmStatusWidget } from '@/features/dashboard/AlarmStatusWidget'
import { SyncStatusWidget } from '@/features/dashboard/SyncStatusWidget'
import { ActivityWidget } from '@/features/dashboard/ActivityWidget'
import { DashboardWidgetGrid } from '@/features/dashboard/DashboardWidgetGrid'
import { BalanceHistorySection } from '@/features/dashboard/BalanceHistorySection'

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1)
}

function DashboardSection() {
  const { data: result, isLoading, error } = useGetDashboardSummary()
  const data = result?.status === 200 ? result.data : undefined

  if (isLoading) {
    return (
      <div className="space-y-6">
        <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-4">
          <Skeleton className="h-36 rounded-xl" />
          <Skeleton className="h-36 rounded-xl" />
          <Skeleton className="h-36 rounded-xl" />
          <Skeleton className="h-36 rounded-xl" />
        </div>
        <div className="grid gap-6 lg:grid-cols-3 items-start">
          <Skeleton className="lg:col-span-2 h-64 rounded-xl" />
          <Skeleton className="h-48 rounded-xl" />
        </div>
      </div>
    )
  }

  if (error || !data) {
    return <div className="text-destructive">Failed to load dashboard</div>
  }

  return (
    <div className="space-y-6">
      {/* R-c (plan §8 Phase D / Phase G task 4): 4th stat card wires activity_24h; the balance
          card now shows the real total_balance figure instead of the accounts_total COUNT it
          used to mislabel as a dollar amount. */}
      <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-4">
        <BalanceSummaryCard totalBalance={data.total_balance} accountsTotal={data.accounts_total} />
        <AlarmStatusWidget activeAlarmsCount={data.active_alarms_count} />
        <SyncStatusWidget lastSyncAt={data.last_sync_at ?? null} />
        <ActivityWidget activity24h={data.activity_24h} />
      </div>

      {/* Phase I.11: real cross-account aggregate, replacing the per-account fallback kept
          through cutover. Renders nothing (not even a skeleton) once loaded if the caller has no
          balance history yet -- not an error state, just nothing to show. */}
      <BalanceHistorySection />

      <DashboardWidgetGrid dashboardSummary={data} />
    </div>
  )
}

function IndexPage() {
  const { username, firstName, lastName } = useAuth()
  const displayName =
    firstName && lastName
      ? `${capitalize(firstName)} ${capitalize(lastName)}`
      : username
        ? capitalize(username)
        : ''

  return (
    <AppShell>
      <div className="space-y-6 p-6 max-w-7xl mx-auto">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            Hello {displayName}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Overview of your connected accounts and active alarms.
          </p>
        </div>

        {/* Phase I.5 deleted the `_forbid_superadmin` 403 gate: superadmin is now a normal data
            user, subject to the same per-resource-group scope as everybody else, so the dashboard
            is shown unconditionally. */}
        <DashboardSection />
      </div>
    </AppShell>
  )
}

export const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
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
  component: IndexPage,
})

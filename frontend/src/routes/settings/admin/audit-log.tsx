import { useState } from 'react'
import { createRoute, redirect } from '@tanstack/react-router'
import { rootRoute } from '../../__root'
import { AppShell } from '@/components/layout/AppShell'
import { SettingsTabs } from '@/components/layout/SettingsTabs'
import type { AuthContextValue } from '@/features/auth/AuthProvider'
import { useListAuditLog } from '@/generated/admin/admin'
import { Card, CardContent, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'

export const settingsAdminAuditLogRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings/admin/audit-log',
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
  component: AuditLogTabPage,
})

/** Phase I.6 (plan §9 item 6): scope is security/administrative events only (login/logout,
 *  password change, user create/update/deactivate, access-grant create/revoke, invites) -- see
 *  backend/src/entities/audit-log.ts's doc comment. Not a generic data-mutation log. */
const ACTION_LABELS: Record<string, string> = {
  login_success: 'Login',
  login_failure: 'Failed login',
  logout: 'Logout',
  password_changed: 'Password changed',
  user_created: 'User created',
  user_updated: 'User updated',
  user_deactivated: 'User deactivated',
  user_invited: 'User invited',
  invite_accepted: 'Invite accepted',
  access_grant_created: 'Access grant created',
  access_grant_revoked: 'Access grant revoked',
}

function AuditLogTabPage() {
  const [action, setAction] = useState('')
  const [actorUsername, setActorUsername] = useState('')
  const [fromDate, setFromDate] = useState('')
  const [toDate, setToDate] = useState('')

  const { data: result, isLoading } = useListAuditLog({
    action: action.length > 0 ? action : undefined,
    from: fromDate.length > 0 ? new Date(fromDate).toISOString() : undefined,
    to: toDate.length > 0 ? new Date(toDate).toISOString() : undefined,
    limit: 200,
  })
  const allEntries = result?.status === 200 ? result.data : []
  // `actor_username` filtering happens client-side over the already-fetched, limit-capped page --
  // the contract's `actor_user_id` filter needs a resolved user id, which this simple text field
  // doesn't have; a username substring match over the visible page is a reasonable narrower
  // convenience filter, not a claim of exhaustive server-side search.
  const entries =
    actorUsername.trim().length > 0
      ? allEntries.filter((e) =>
          (e.actor_username ?? '').toLowerCase().includes(actorUsername.trim().toLowerCase()),
        )
      : allEntries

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
          <h2 className="text-2xl font-semibold tracking-tight text-foreground">Audit log</h2>
          <p className="mt-1 text-muted-foreground">
            Authentication and user/access-lifecycle events (most recent 200, newest first).
          </p>
        </div>

        <Card>
          <CardContent className="p-4 space-y-4">
            <CardTitle className="text-base">Filters</CardTitle>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="audit-action">Action</Label>
                <select
                  id="audit-action"
                  className="h-9 rounded-md border border-input bg-background px-3 text-sm"
                  value={action}
                  onChange={(e) => setAction(e.target.value)}
                >
                  <option value="">All actions</option>
                  {Object.entries(ACTION_LABELS).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="audit-actor">Actor username contains</Label>
                <Input
                  id="audit-actor"
                  value={actorUsername}
                  onChange={(e) => setActorUsername(e.target.value)}
                  placeholder="e.g. alice"
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="audit-from">From</Label>
                <Input
                  id="audit-from"
                  type="date"
                  value={fromDate}
                  onChange={(e) => setFromDate(e.target.value)}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="audit-to">To</Label>
                <Input
                  id="audit-to"
                  type="date"
                  value={toDate}
                  onChange={(e) => setToDate(e.target.value)}
                />
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-4 space-y-3">
            {isLoading ? (
              <div className="space-y-2">
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
              </div>
            ) : entries.length === 0 ? (
              <p className="text-sm text-muted-foreground">No matching audit entries.</p>
            ) : (
              <div className="divide-y divide-border rounded-lg border border-border">
                {entries.map((entry) => (
                  <div key={entry.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
                    <div>
                      <p className="font-medium text-foreground">
                        {ACTION_LABELS[entry.action] ?? entry.action}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {entry.actor_username ?? 'Unknown actor'}
                        {entry.target_type ? ` → ${entry.target_type}` : ''}
                      </p>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {new Date(entry.occurred_at).toLocaleString()}
                    </p>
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

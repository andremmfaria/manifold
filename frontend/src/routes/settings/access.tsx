import { useState, useMemo } from 'react'
import { createRoute, redirect } from '@tanstack/react-router'
import { rootRoute } from '../__root'
import { AppShell } from '@/components/layout/AppShell'
import { SettingsTabs } from '@/components/layout/SettingsTabs'
import { NotYetAvailableBanner } from '@/components/NotYetAvailable'
import type { AuthContextValue } from '@/features/auth/AuthProvider'
import { useAuth } from '@/features/auth/useAuth'
import {
  useAccessGrants,
  useCreateAccessGrant,
  useDeleteAccessGrant,
  useLookupUserByUsername,
} from '@/features/users/useUsers'
import type { ColumnDef } from '@tanstack/react-table'
import type { AccessGrantResponse } from '@/generated/models'
import { Skeleton } from '@/components/ui/skeleton'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Card, CardContent, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { DataTable } from '@/components/ui/data-table'

// Moved from the old standalone `/settings/access` route into the Personal > Sharing tab
// (plan §8 Phase 4 item 4 / item 9). This is the EXISTING whole-account viewer/editor grant
// feature — kept fully functional, unchanged. It is distinct from the comp's 11-resource-group
// R/RW grant modal, which the plan (Conflict 6, hard constraint) explicitly forbids building
// here; that richer model is cross-referenced below and lands post-cutover at Phase I.5.
export const settingsAccessRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings/personal/sharing',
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
  component: AccessPage,
})

const ROLE_OPTIONS = ['viewer', 'editor'] as const

function GrantAccessDialog({ ownerUserId }: { ownerUserId: string }) {
  const [open, setOpen] = useState(false)
  const [username, setUsername] = useState('')
  const [role, setRole] = useState<string>('viewer')
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  const lookupUser = useLookupUserByUsername()
  const createGrant = useCreateAccessGrant(ownerUserId)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!username.trim()) return
    setErrorMessage(null)
    try {
      // Resolve the username to a user id via the real parity lookup op (superadmin-only
      // list-users can't be relied on for a non-superadmin caller), then create the grant.
      const lookup = await lookupUser.mutateAsync(username.trim())
      await createGrant.mutateAsync({ grantee_user_id: lookup.id, role })
      setUsername('')
      setRole('viewer')
      setOpen(false)
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Failed to grant access. Check the username and try again.',
      )
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) {
          createGrant.reset()
          lookupUser.reset()
          setErrorMessage(null)
        }
      }}
    >
      <DialogTrigger asChild>
        <Button>Grant access</Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Grant access</DialogTitle>
          <DialogDescription>
            Give another user access to your accounts. Enter their user ID and the role to assign.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="grantee-username">Username</Label>
            <Input
              id="grantee-username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="e.g. jdoe"
              autoComplete="off"
              required
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="grantee-role">Role</Label>
            <select
              id="grantee-role"
              value={role}
              onChange={(e) => setRole(e.target.value)}
              className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm capitalize shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              {ROLE_OPTIONS.map((opt) => (
                <option key={opt} value={opt} className="capitalize">
                  {opt}
                </option>
              ))}
            </select>
          </div>
          {errorMessage && (
            <div className="rounded-md bg-destructive/10 border border-destructive/20 p-3 text-sm text-destructive">
              {errorMessage}
            </div>
          )}
          <DialogFooter>
            <Button
              type="submit"
              disabled={createGrant.isPending || lookupUser.isPending || !username.trim()}
            >
              {createGrant.isPending || lookupUser.isPending ? 'Granting…' : 'Grant access'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function AccessPage() {
  const { id: ownerUserId } = useAuth()

  const { data: grants, isLoading, error } = useAccessGrants(ownerUserId ?? '')
  const revokeGrant = useDeleteAccessGrant(ownerUserId ?? '')

  const columns = useMemo<ColumnDef<AccessGrantResponse, any>[]>(
    () => [
      {
        id: 'grantee',
        accessorKey: 'grantee_username',
        meta: { label: 'Grantee' },
        header: 'Grantee',
        cell: ({ row }) => (
          <span className="font-medium text-foreground">{row.original.grantee_username}</span>
        ),
      },
      {
        id: 'access_level',
        accessorKey: 'role',
        meta: { label: 'Access Level' },
        header: 'Access Level',
        cell: ({ row }) => (
          <Badge variant="secondary" className="capitalize">
            {row.original.role}
          </Badge>
        ),
      },
      {
        id: 'granted_at',
        accessorKey: 'granted_at',
        meta: { label: 'Granted At' },
        header: 'Granted At',
        cell: ({ row }) => (
          <span className="text-muted-foreground">
            {new Date(row.original.granted_at).toLocaleDateString()}
          </span>
        ),
      },
      {
        id: 'actions',
        meta: { label: 'Actions' },
        header: () => <div className="text-right">Actions</div>,
        enableHiding: false,
        enableResizing: false,
        cell: ({ row }) => (
          <div className="text-right">
            <Button
              variant="destructive"
              size="sm"
              onClick={() => revokeGrant.mutate(row.original.id)}
              disabled={revokeGrant.isPending}
            >
              Revoke
            </Button>
          </div>
        ),
      },
    ],
    [revokeGrant],
  )

  return (
    <AppShell>
      <div className="p-6 max-w-4xl mx-auto space-y-8">
        <div>
          <h2 className="text-2xl font-semibold tracking-tight text-foreground">Settings</h2>
          <p className="mt-1 text-muted-foreground">Manage your personal account settings.</p>
        </div>
        <SettingsTabs section="personal" />

        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-2xl font-semibold tracking-tight text-foreground">Sharing</h2>
            <p className="mt-1 text-muted-foreground">Manage who has access to your data.</p>
          </div>
          {ownerUserId && <GrantAccessDialog ownerUserId={ownerUserId} />}
        </div>

        <NotYetAvailableBanner phaseRef="Phase I.5">
          This grants whole-account access. Finer-grained, per-resource-group sharing (matching the
          richer grant model) is coming.
        </NotYetAvailableBanner>

        {error && (
          <div className="rounded-lg bg-destructive/10 border border-destructive/20 p-4 text-sm text-destructive">
            Failed to load access grants
          </div>
        )}

        <Card>
          <CardContent className="p-4">
            {isLoading ? (
              <div className="space-y-3">
                <Skeleton className="h-12 w-full" />
                <Skeleton className="h-12 w-full" />
              </div>
            ) : (
              <DataTable
                columns={columns}
                data={grants ?? []}
                emptyMessage="You haven't granted access to anyone."
                storageKey="access-grants"
                toolbar={<CardTitle>Active Grants</CardTitle>}
              />
            )}
          </CardContent>
        </Card>
      </div>
    </AppShell>
  )
}

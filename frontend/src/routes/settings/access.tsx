import { useMemo, useState } from 'react'
import { createRoute, redirect } from '@tanstack/react-router'
import { toast } from 'sonner'
import { rootRoute } from '../__root'
import { AppShell } from '@/components/layout/AppShell'
import { SettingsTabs } from '@/components/layout/SettingsTabs'
import type { AuthContextValue } from '@/features/auth/AuthProvider'
import { useAuth } from '@/features/auth/useAuth'
import {
  useAccessGrants,
  useCreateAccessGrant,
  useDeleteAccessGrant,
  useLookupUserByUsername,
} from '@/features/users/useUsers'
import type { ColumnDef } from '@tanstack/react-table'
import type { AccessGrantResponse, AccessLevel } from '@/generated/models'
import { ResourceGroup } from '@/generated/models'
import { Skeleton } from '@/components/ui/skeleton'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Checkbox } from '@/components/ui/checkbox'
import { Card, CardContent, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { DataTable } from '@/components/ui/data-table'
import { cn } from '@/lib/utils'

// Moved from the old standalone `/settings/access` route into the Personal > Sharing tab
// (plan §8 Phase 4 item 4 / item 9). Phase I.5 (plan §9 item 5) replaced the whole-account
// viewer/editor grant with per-resource-group R/RW grants (backend: `backend/src/entities/
// users.ts`'s `RESOURCE_GROUPS`, `backend/src/handlers/users.ts`'s upsert-semantics
// `createAccessGrant`) — this file now builds the real "Manage access" modal design-inventory.md
// (line 71) called for, rather than the interim whole-account stub.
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

// Display order + labels for the 11 resource groups. Deliberately NOT a 1:1 copy of
// design-inventory.md's row list (line 102: "Accounts & balances, Transactions, Cards,
// Connections, Direct debits & standing orders, Recurrence profiles, Alarms, Notifiers &
// deliveries, Identities (merge / dedup), Dashboard & events, Sync") -- that list predates the
// backend model landing in I.5 and combines rows (direct debits + standing orders; dashboard +
// events) that the backend's `AccountAccess.resource_group` enum grants INDEPENDENTLY, and
// includes a standalone "Sync" row + a "Dashboard" row that don't exist as backend resource
// groups at all (sync folds under `connections`, dashboard is a cross-group summary with no own
// permission -- see `backend/src/entities/users.ts`'s doc comment for the rationale, confirmed
// against plan §9 item 5 as authoritative over the comp). Each row here maps 1:1 to one
// `resource_group` enum value, since that's the real grain of a grant row in the database --
// merging two backend-independent groups into one UI control would silently misrepresent what a
// single None/R/RW selection actually grants.
const RESOURCE_GROUP_ORDER: ResourceGroup[] = [
  ResourceGroup.accounts,
  ResourceGroup.transactions,
  ResourceGroup.cards,
  ResourceGroup.connections,
  ResourceGroup.direct_debits,
  ResourceGroup.standing_orders,
  ResourceGroup.recurrence_profiles,
  ResourceGroup.alarms,
  ResourceGroup.notifiers,
  ResourceGroup.identities,
  ResourceGroup.events,
]

const RESOURCE_GROUP_LABELS: Record<ResourceGroup, string> = {
  accounts: 'Accounts & balances',
  transactions: 'Transactions',
  cards: 'Cards',
  connections: 'Connections & sync',
  direct_debits: 'Direct debits',
  standing_orders: 'Standing orders',
  recurrence_profiles: 'Recurrence profiles',
  alarms: 'Alarms',
  notifiers: 'Notifiers & deliveries',
  identities: 'Identities (merge / dedup)',
  events: 'Events',
}

type LevelSelection = 'none' | AccessLevel

const LEVEL_OPTIONS: { value: LevelSelection; label: string }[] = [
  { value: 'none', label: 'None' },
  { value: 'R', label: 'R' },
  { value: 'RW', label: 'RW' },
]

function LevelSegmented({
  value,
  onChange,
  idPrefix,
}: {
  value: LevelSelection
  onChange: (next: LevelSelection) => void
  idPrefix: string
}) {
  return (
    <div
      role="radiogroup"
      aria-label="Access level"
      className="inline-flex rounded-md border border-input p-0.5"
    >
      {LEVEL_OPTIONS.map((opt) => (
        <button
          key={opt.value}
          type="button"
          role="radio"
          aria-checked={value === opt.value}
          id={`${idPrefix}-${opt.value}`}
          onClick={() => onChange(opt.value)}
          className={cn(
            'rounded-[5px] px-3 py-1 text-xs font-medium transition-colors',
            value === opt.value
              ? 'bg-primary text-primary-foreground'
              : 'text-muted-foreground hover:bg-muted hover:text-foreground',
          )}
        >
          {opt.label}
        </button>
      ))}
    </div>
  )
}

/** One grantee's per-group selections, keyed by resource_group. Seeded from that grantee's
 *  existing grant rows (defaulting to 'none' for any group with no row yet). */
function seedSelections(
  existingGrants: AccessGrantResponse[],
): Record<ResourceGroup, LevelSelection> {
  const seeded = Object.fromEntries(RESOURCE_GROUP_ORDER.map((g) => [g, 'none'])) as Record<
    ResourceGroup,
    LevelSelection
  >
  for (const grant of existingGrants) {
    seeded[grant.resource_group] = grant.level
  }
  return seeded
}

function ManageAccessDialog({
  ownerUserId,
  grantee,
  existingGrants,
  open,
  onOpenChange,
}: {
  ownerUserId: string
  // `null` grantee = "add a new person" flow: resolve a username to a user id first, then show
  // the same 11-row grid. Non-null = editing an existing grantee's grants (username locked).
  grantee: { id: string; username: string } | null
  existingGrants: AccessGrantResponse[]
  open: boolean
  onOpenChange: (next: boolean) => void
}) {
  const [username, setUsername] = useState('')
  const [resolved, setResolved] = useState<{ id: string; username: string } | null>(grantee)
  const [lookupError, setLookupError] = useState<string | null>(null)
  const [selections, setSelections] = useState<Record<ResourceGroup, LevelSelection>>(() =>
    seedSelections(existingGrants),
  )
  const [identitiesConfirmed, setIdentitiesConfirmed] = useState(
    (existingGrants.find((g) => g.resource_group === 'identities')?.level ?? 'none') === 'RW',
  )
  const [saving, setSaving] = useState(false)

  const lookupUser = useLookupUserByUsername()
  const createGrant = useCreateAccessGrant(ownerUserId)
  const deleteGrant = useDeleteAccessGrant(ownerUserId)

  function resetState() {
    setUsername('')
    setResolved(grantee)
    setLookupError(null)
    setSelections(seedSelections(existingGrants))
    setIdentitiesConfirmed(
      (existingGrants.find((g) => g.resource_group === 'identities')?.level ?? 'none') === 'RW',
    )
  }

  function handleOpenChange(next: boolean) {
    if (!next) resetState()
    onOpenChange(next)
  }

  async function handleLookup(e: React.FormEvent) {
    e.preventDefault()
    if (!username.trim()) return
    setLookupError(null)
    try {
      const user = await lookupUser.mutateAsync(username.trim())
      setResolved({ id: user.id, username: user.username })
    } catch (err) {
      setLookupError(err instanceof Error ? err.message : 'Lookup failed')
    }
  }

  const identitiesNeedsConfirm = selections.identities === 'RW' && !identitiesConfirmed

  async function handleSave() {
    if (!resolved) return
    setSaving(true)
    try {
      const ops: Promise<unknown>[] = []
      for (const group of RESOURCE_GROUP_ORDER) {
        const next = selections[group]
        const existing = existingGrants.find((g) => g.resource_group === group)
        if (next === 'none') {
          if (existing) ops.push(deleteGrant.mutateAsync(existing.id))
        } else if (!existing || existing.level !== next) {
          ops.push(
            createGrant.mutateAsync({
              grantee_user_id: resolved.id,
              resource_group: group,
              level: next,
            }),
          )
        }
      }
      if (ops.length === 0) {
        handleOpenChange(false)
        return
      }
      const results = await Promise.allSettled(ops)
      const failures = results.filter((r) => r.status === 'rejected').length
      if (failures === 0) {
        toast.success(`Access updated for ${resolved.username}`)
      } else {
        toast.warning(`${results.length - failures} of ${results.length} changes saved`)
      }
      handleOpenChange(false)
    } finally {
      setSaving(false)
    }
  }

  async function handleRevokeAll() {
    if (!resolved || existingGrants.length === 0) return
    setSaving(true)
    try {
      const results = await Promise.allSettled(
        existingGrants.map((g) => deleteGrant.mutateAsync(g.id)),
      )
      const failures = results.filter((r) => r.status === 'rejected').length
      if (failures === 0) {
        toast.success(`Revoked all access for ${resolved.username}`)
      } else {
        toast.warning(`${results.length - failures} of ${results.length} revocations succeeded`)
      }
      handleOpenChange(false)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{resolved ? `Manage access for ${resolved.username}` : 'Add person'}</DialogTitle>
          {!resolved && (
            <DialogDescription>
              Enter the username of the person you want to share access with.
            </DialogDescription>
          )}
        </DialogHeader>

        {!resolved ? (
          <form onSubmit={handleLookup} className="space-y-4">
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
            {lookupError && (
              <div className="rounded-md bg-destructive/10 border border-destructive/20 p-3 text-sm text-destructive">
                {lookupError}
              </div>
            )}
            <DialogFooter>
              <Button type="submit" disabled={lookupUser.isPending || !username.trim()}>
                {lookupUser.isPending ? 'Looking up…' : 'Continue'}
              </Button>
            </DialogFooter>
          </form>
        ) : (
          <>
            <div className="max-h-[50vh] space-y-1 overflow-y-auto pr-1">
              {RESOURCE_GROUP_ORDER.map((group) => (
                <div key={group} className="space-y-1.5 border-b border-border py-2 last:border-0">
                  <div className="flex items-center justify-between gap-4">
                    <span className="text-sm text-foreground">{RESOURCE_GROUP_LABELS[group]}</span>
                    <LevelSegmented
                      idPrefix={`level-${group}`}
                      value={selections[group]}
                      onChange={(next) => setSelections((prev) => ({ ...prev, [group]: next }))}
                    />
                  </div>
                  {group === 'identities' && selections.identities === 'RW' && (
                    <label className="flex items-start gap-2 text-xs text-muted-foreground">
                      <Checkbox
                        checked={identitiesConfirmed}
                        onCheckedChange={(v) => setIdentitiesConfirmed(v === true)}
                        className="mt-0.5"
                      />
                      I understand RW access to Identities allows merging and unmerging this
                      person's accounts.
                    </label>
                  )}
                </div>
              ))}
            </div>
            <DialogFooter className="flex-row items-center justify-between sm:justify-between">
              <Button
                type="button"
                variant="destructive"
                onClick={handleRevokeAll}
                disabled={saving || existingGrants.length === 0}
              >
                Revoke all
              </Button>
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => handleOpenChange(false)}
                  disabled={saving}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  onClick={handleSave}
                  disabled={saving || identitiesNeedsConfirm}
                  title={
                    identitiesNeedsConfirm ? 'Confirm the Identities RW checkbox above' : undefined
                  }
                >
                  {saving ? 'Saving…' : 'Save access'}
                </Button>
              </div>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

interface GranteeRow {
  granteeUserId: string
  granteeUsername: string
  grants: AccessGrantResponse[]
  latestGrantedAt: string
}

function AccessPage() {
  const { id: ownerUserId } = useAuth()
  const { data: grants, isLoading, error } = useAccessGrants(ownerUserId ?? '')

  const [addOpen, setAddOpen] = useState(false)
  const [manageGrantee, setManageGrantee] = useState<{ id: string; username: string } | null>(null)

  const granteeRows = useMemo<GranteeRow[]>(() => {
    const byGrantee = new Map<string, GranteeRow>()
    for (const grant of grants ?? []) {
      const existing = byGrantee.get(grant.grantee_user_id)
      if (existing) {
        existing.grants.push(grant)
        if (grant.granted_at > existing.latestGrantedAt) existing.latestGrantedAt = grant.granted_at
      } else {
        byGrantee.set(grant.grantee_user_id, {
          granteeUserId: grant.grantee_user_id,
          granteeUsername: grant.grantee_username,
          grants: [grant],
          latestGrantedAt: grant.granted_at,
        })
      }
    }
    return Array.from(byGrantee.values())
  }, [grants])

  const columns = useMemo<ColumnDef<GranteeRow, any>[]>(
    () => [
      {
        id: 'grantee',
        accessorKey: 'granteeUsername',
        meta: { label: 'Person' },
        header: 'Person',
        cell: ({ row }) => (
          <span className="font-medium text-foreground">{row.original.granteeUsername}</span>
        ),
      },
      {
        id: 'access',
        meta: { label: 'Access' },
        header: 'Access',
        cell: ({ row }) => (
          <div className="flex flex-wrap gap-1">
            {row.original.grants.map((g) => (
              <Badge key={g.id} variant="secondary" className="text-xs">
                {RESOURCE_GROUP_LABELS[g.resource_group]}: {g.level}
              </Badge>
            ))}
          </div>
        ),
      },
      {
        id: 'granted_at',
        accessorKey: 'latestGrantedAt',
        meta: { label: 'Last Updated' },
        header: 'Last Updated',
        cell: ({ row }) => (
          <span className="text-muted-foreground">
            {new Date(row.original.latestGrantedAt).toLocaleDateString()}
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
              variant="outline"
              size="sm"
              onClick={() =>
                setManageGrantee({
                  id: row.original.granteeUserId,
                  username: row.original.granteeUsername,
                })
              }
            >
              Manage
            </Button>
          </div>
        ),
      },
    ],
    [],
  )

  const manageGranteeGrants = manageGrantee
    ? (grants ?? []).filter((g) => g.grantee_user_id === manageGrantee.id)
    : []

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
            <p className="mt-1 text-muted-foreground">
              Manage who has access to your data, per resource group.
            </p>
          </div>
          <Button onClick={() => setAddOpen(true)}>Add person</Button>
        </div>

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
                data={granteeRows}
                emptyMessage="You haven't granted access to anyone."
                storageKey="access-grants"
                toolbar={<CardTitle>Active Grants</CardTitle>}
              />
            )}
          </CardContent>
        </Card>
      </div>

      {ownerUserId && addOpen && (
        <ManageAccessDialog
          ownerUserId={ownerUserId}
          grantee={null}
          existingGrants={[]}
          open={addOpen}
          onOpenChange={setAddOpen}
        />
      )}

      {ownerUserId && manageGrantee && (
        <ManageAccessDialog
          ownerUserId={ownerUserId}
          grantee={manageGrantee}
          existingGrants={manageGranteeGrants}
          open={!!manageGrantee}
          onOpenChange={(next) => {
            if (!next) setManageGrantee(null)
          }}
        />
      )}
    </AppShell>
  )
}

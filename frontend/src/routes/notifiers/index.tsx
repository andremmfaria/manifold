import { createRoute, redirect, Link } from '@tanstack/react-router'
import { Plus } from 'lucide-react'
import { toast } from 'sonner'
import { AppShell } from '@/components/layout/AppShell'
import type { AuthContextValue } from '@/features/auth/AuthProvider'
import { NotifierCard } from '@/features/notifiers/NotifierCard'
import {
  useNotifiers,
  useTestNotifier,
  useUpdateNotifier,
  useDeleteNotifier,
} from '@/features/notifiers/useNotifiers'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { rootRoute } from '../__root'

export const notifiersIndexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/notifiers',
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
  component: NotifiersPage,
})

function NotifiersPage() {
  const { data, isLoading } = useNotifiers()
  const { mutate: testNotifier, isPending: isTesting } = useTestNotifier()
  const { mutate: updateNotifier, isPending: isToggling } = useUpdateNotifier()
  const { mutate: deleteNotifier, isPending: isDeleting } = useDeleteNotifier()

  const handleTest = (id: string) => {
    testNotifier(id, {
      onSuccess: (result) => {
        if (result.ok) {
          toast.success('Test notification delivered successfully')
        } else {
          toast.warning('Test notification was not delivered')
        }
      },
      onError: (err: Error) => toast.error(`Failed to send test: ${err.message}`),
    })
  }

  const handleToggle = (id: string, nextEnabled: boolean) => {
    updateNotifier(
      { id, data: { is_enabled: nextEnabled } },
      {
        onSuccess: () => toast.success(nextEnabled ? 'Notifier enabled' : 'Notifier disabled'),
        onError: (err: Error) => toast.error(err.message),
      },
    )
  }

  const handleDelete = (id: string, name: string) => {
    if (!window.confirm(`Delete notifier "${name}"? This cannot be undone.`)) return
    deleteNotifier(id, {
      onSuccess: () => toast.success('Notifier deleted'),
      onError: (err: Error) => toast.error(err.message),
    })
  }

  return (
    <AppShell>
      <div className="space-y-6 p-6 max-w-4xl mx-auto">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-foreground">Notifiers</h1>
            <p className="mt-1 text-muted-foreground">
              Configure how you receive alarm notifications.
            </p>
          </div>
          <Button asChild>
            <Link to="/notifiers/new">
              <Plus className="h-4 w-4" />
              Add Notifier
            </Link>
          </Button>
        </div>

        {isLoading ? (
          <div className="grid gap-4">
            <Skeleton className="h-20 rounded-xl" />
            <Skeleton className="h-20 rounded-xl" />
          </div>
        ) : (
          <div className="grid gap-4">
            {data?.items.map((notifier) => (
              <NotifierCard
                key={notifier.id}
                notifier={notifier}
                onTest={() => handleTest(notifier.id)}
                isTesting={isTesting}
                onToggleEnabled={() => handleToggle(notifier.id, !notifier.is_enabled)}
                isToggling={isToggling}
                onDelete={() => handleDelete(notifier.id, notifier.name)}
                isDeleting={isDeleting}
              />
            ))}
            {data?.items.length === 0 && (
              <div className="text-center p-12 border border-border rounded-xl border-dashed bg-muted/30">
                <p className="text-muted-foreground">No notifiers configured yet.</p>
              </div>
            )}
          </div>
        )}
      </div>
    </AppShell>
  )
}

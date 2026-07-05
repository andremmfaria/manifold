import { Link2 } from 'lucide-react'
import { Link } from '@tanstack/react-router'
import { ConnectionStatusBadge } from '@/features/connections/ConnectionStatusBadge'
import { useConnections } from '@/features/connections/useConnections'
import { Skeleton } from '@/components/ui/skeleton'

// Widget-to-endpoint mapping (plan §8 Phase 4, R-b/B-2): Connection health widget -> /connections.
export function ConnectionHealthWidget() {
  const { data, isLoading } = useConnections()
  const connections = data ?? []

  if (isLoading) {
    return (
      <div className="space-y-2 p-4">
        <Skeleton className="h-8 w-full" />
        <Skeleton className="h-8 w-full" />
      </div>
    )
  }

  if (connections.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 py-8 text-center">
        <Link2 className="h-8 w-8 text-muted-foreground/30" />
        <p className="text-sm text-muted-foreground">No connections yet.</p>
      </div>
    )
  }

  return (
    <div className="divide-y divide-border">
      {connections.slice(0, 8).map((connection) => (
        <Link
          key={connection.id}
          to="/connections/$connectionId"
          params={{ connectionId: connection.id }}
          className="flex items-center justify-between gap-3 p-3 outline-none hover:bg-accent focus-visible:bg-accent"
        >
          <span className="truncate text-sm font-medium text-foreground">
            {connection.display_name || connection.provider_type}
          </span>
          <ConnectionStatusBadge status={connection.status} />
        </Link>
      ))}
    </div>
  )
}

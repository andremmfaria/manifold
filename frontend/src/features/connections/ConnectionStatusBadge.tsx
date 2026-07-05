import { Badge } from '@/components/ui/badge'

// Design-brief.md §7: "CONNECTED teal, DISCONNECTED/REAUTH_REQUIRED
// destructive" — the destructive Badge variant is already teal-analogous
// low-opacity styling, so negative states need no extra className.
const NEGATIVE_STATUSES = new Set(['error', 'disconnected', 'reauth_required'])
const POSITIVE_STATUSES = new Set(['active', 'connected'])

export function ConnectionStatusBadge({ status }: { status: string }) {
  const isNegative = NEGATIVE_STATUSES.has(status)
  const isPositive = POSITIVE_STATUSES.has(status)

  const className = isPositive ? 'bg-primary/10 text-primary border-transparent' : undefined
  const variant = isNegative ? 'destructive' : isPositive ? 'outline' : 'secondary'

  return (
    <Badge variant={variant} className={className}>
      {status}
    </Badge>
  )
}

import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'

// Design-brief.md §10: "OK teal muted / PENDING neutral / FIRING destructive
// / RESOLVED lighter neutral / MUTED grey italic-strikethrough."
const stateVariantMap: Record<
  string,
  { variant: 'default' | 'secondary' | 'destructive' | 'outline'; extra?: string }
> = {
  ok: {
    variant: 'outline',
    extra: 'border-primary/50 bg-primary/10 text-primary',
  },
  pending: { variant: 'secondary' },
  firing: { variant: 'destructive' },
  resolved: {
    variant: 'outline',
    extra: 'border-transparent bg-muted/50 text-muted-foreground',
  },
  muted: { variant: 'secondary', extra: 'italic line-through' },
}

export function AlarmStateBadge({ state }: { state: string }) {
  const mapping = stateVariantMap[state] ?? { variant: 'secondary' as const }
  return (
    <Badge variant={mapping.variant} className={cn(mapping.extra)}>
      {state.toUpperCase()}
    </Badge>
  )
}

import { cn } from '@/lib/utils'

interface StatusBadgeProps {
  status: string
  className?: string
}

// Semantic 3-tier status dictionary (design-brief.md §3/§7/§10):
// teal low-opacity = positive/ok, destructive low-opacity = error/firing,
// muted = neutral. RESOLVED gets a lighter neutral; MUTED gets a
// strikethrough/italic treatment on top of the neutral tier. No hue other
// than teal/destructive is used anywhere in this dictionary.
const STATUS_COLORS: Record<string, string> = {
  // positive / ok — teal low-opacity
  active: 'bg-primary/10 text-primary',
  ok: 'bg-primary/10 text-primary',
  connected: 'bg-primary/10 text-primary',
  synced: 'bg-primary/10 text-primary',
  success: 'bg-primary/10 text-primary',
  delivered: 'bg-primary/10 text-primary',

  // neutral (in-progress / awaiting) — muted
  pending: 'bg-muted text-muted-foreground',
  syncing: 'bg-muted text-muted-foreground',

  // error / firing — destructive low-opacity
  firing: 'bg-destructive/10 text-destructive',
  failed: 'bg-destructive/10 text-destructive',
  error: 'bg-destructive/10 text-destructive',
  disconnected: 'bg-destructive/10 text-destructive',
  reauth_required: 'bg-destructive/10 text-destructive',
  expired: 'bg-destructive/10 text-destructive',

  // resolved / inactive — lighter neutral
  resolved: 'bg-muted/50 text-muted-foreground',
  inactive: 'bg-muted/50 text-muted-foreground',

  // muted state — neutral + strikethrough/italic
  muted: 'bg-muted text-muted-foreground line-through italic',
}

export function StatusBadge({ status, className }: StatusBadgeProps) {
  const color = STATUS_COLORS[status.toLowerCase()] || 'bg-muted text-muted-foreground'

  return (
    <span
      className={cn(
        'inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold',
        color,
        className,
      )}
    >
      {status.charAt(0).toUpperCase() + status.slice(1)}
    </span>
  )
}

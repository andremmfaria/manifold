import { cn } from '@/lib/utils'

interface ObservabilityTagProps {
  sourceType: 'observed' | 'inferred' | 'predicted' | string
  className?: string
}

export function ObservabilityTag({ sourceType, className }: ObservabilityTagProps) {
  // Only teal (confirmed/observed data) or grayscale (derived data) —
  // design-brief.md §3 forbids any other hue for this kind of
  // differentiation, so inferred/predicted are distinguished by label only.
  let color = 'bg-muted text-muted-foreground'
  let label = sourceType

  if (sourceType.toLowerCase() === 'observed') {
    color = 'bg-primary/10 text-primary'
    label = 'Observed'
  } else if (sourceType.toLowerCase() === 'inferred') {
    color = 'bg-muted text-muted-foreground'
    label = 'Inferred'
  } else if (sourceType.toLowerCase() === 'predicted') {
    color = 'bg-muted text-muted-foreground'
    label = 'Predicted'
  }

  return (
    <span
      className={cn(
        'inline-flex items-center rounded border border-border px-2 py-0.5 text-xs font-semibold',
        color,
        className,
      )}
    >
      {label}
    </span>
  )
}

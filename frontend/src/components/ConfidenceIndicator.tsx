import { cn } from '@/lib/utils'

interface ConfidenceIndicatorProps {
  confidence: number | null
  showLabel?: boolean
  className?: string
}

export function ConfidenceIndicator({
  confidence,
  showLabel = true,
  className,
}: ConfidenceIndicatorProps) {
  if (confidence === null || confidence === undefined) {
    return <span className="text-muted-foreground text-xs">-</span>
  }

  const percentage = Math.round(confidence * 100)

  // Confidence is metadata, not a status — design-brief.md §7 calls for
  // "muted secondary styling" here, not a red/yellow/green traffic light.
  // Magnitude is conveyed by bar count alone, grayscale throughout.
  const bars = 5
  const activeBars = Math.round(confidence * bars)

  return (
    <div className={cn('flex items-center gap-2', className)}>
      <div className="flex gap-[1px]">
        {Array.from({ length: bars }).map((_, i) => (
          <div
            key={i}
            className={cn('h-3 w-1.5 rounded-sm', i < activeBars ? 'bg-foreground/60' : 'bg-muted')}
          />
        ))}
      </div>
      {showLabel && <span className="text-xs font-medium text-muted-foreground">{percentage}%</span>}
    </div>
  )
}

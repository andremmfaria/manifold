import { Construction } from 'lucide-react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'

/**
 * Explicit "not yet available" state for a Settings tab (or section of one) that has
 * no backend support yet. Per plan §8 Phase 4's no-silent-gap rule: every stub-only
 * tab must show this rather than a broken form or an empty page, and must carry a
 * visible cross-reference to the post-cutover Phase I item that lands it.
 */
export function NotYetAvailable({
  title,
  description,
  phaseRef,
}: {
  title: string
  description?: string
  phaseRef: string
}) {
  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2">
          <Construction className="h-4 w-4 text-muted-foreground" />
          <CardTitle>{title}</CardTitle>
        </div>
      </CardHeader>
      <CardContent className="space-y-2">
        <p className="text-sm text-muted-foreground">
          {description ?? 'This feature is not yet available.'}
        </p>
        <p className="text-xs text-muted-foreground">
          Scheduled: <span className="font-mono">{phaseRef}</span> (lands post-cutover).
        </p>
      </CardContent>
    </Card>
  )
}

/**
 * Compact inline variant for a stub note attached above/below an existing, still-
 * functional feature (e.g. the whole-account Sharing grant, or the idle-timeout
 * Security policy control) — the feature itself is real, this just documents what's
 * still coming for it.
 */
export function NotYetAvailableBanner({
  children,
  phaseRef,
}: {
  children: React.ReactNode
  phaseRef: string
}) {
  return (
    <div className="flex items-start gap-2 rounded-lg border border-border bg-muted/30 p-3 text-xs text-muted-foreground">
      <Construction className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <p>
        {children} Scheduled: <span className="font-mono">{phaseRef}</span> (post-cutover).
      </p>
    </div>
  )
}

import { RefreshCcw } from 'lucide-react'
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'

export function SyncStatusWidget({ lastSyncAt }: { lastSyncAt: string | null }) {
  const syncDate = lastSyncAt ? new Date(lastSyncAt) : null
  // Stale if last sync was more than 24h ago
  const isStale = syncDate ? new Date().getTime() - syncDate.getTime() > 1000 * 60 * 60 * 24 : true

  // Staleness is a neutral-emphasis signal, not an error — design-brief.md
  // Do/Don't bans amber as a semantic hue, so this is grayscale-only.
  // (A dedicated "Attention" treatment is scheduled separately once Phase D
  // finalizes the connections resource shape; this is the hue fix only.)
  return (
    <Card className={isStale && lastSyncAt ? 'ring-1 ring-foreground/15' : undefined}>
      <CardHeader>
        <div className="flex items-center gap-2">
          <RefreshCcw
            className={`h-4 w-4 ${isStale && lastSyncAt ? 'text-foreground' : 'text-muted-foreground'}`}
          />
          <CardTitle>Last Sync</CardTitle>
          {isStale && lastSyncAt && (
            <Badge variant="secondary" className="ml-auto">
              Stale
            </Badge>
          )}
        </div>
      </CardHeader>
      <CardContent>
        <span className="text-xl font-semibold tracking-tight text-foreground">
          {syncDate ? syncDate.toLocaleString() : 'Never'}
        </span>
        {isStale && lastSyncAt && (
          <p className="mt-1 text-sm text-muted-foreground">Data may be stale</p>
        )}
      </CardContent>
    </Card>
  )
}

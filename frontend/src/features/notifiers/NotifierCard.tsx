import { useState } from 'react'
import type { Notifier } from '@/generated/models'
import { Bell, Activity, Send, Trash2, ChevronDown, ChevronUp } from 'lucide-react'
import { Card, CardContent } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useNotifierDeliveries } from './useNotifiers'

export function NotifierCard({
  notifier,
  onTest,
  isTesting = false,
  onToggleEnabled,
  isToggling = false,
  onDelete,
  isDeleting = false,
}: {
  notifier: Notifier
  onTest?: () => void
  isTesting?: boolean
  onToggleEnabled?: () => void
  isToggling?: boolean
  onDelete?: () => void
  isDeleting?: boolean
}) {
  const [deliveriesOpen, setDeliveriesOpen] = useState(false)
  const { data: deliveries, isLoading: deliveriesLoading } = useNotifierDeliveries(
    notifier.id,
    deliveriesOpen,
  )

  return (
    <Card>
      <CardContent className="flex items-center justify-between py-4">
        <div className="flex items-start gap-4">
          <div className="flex h-10 w-10 items-center justify-center rounded-full bg-muted">
            <Bell className="h-5 w-5 text-muted-foreground" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h3 className="font-semibold text-foreground">{notifier.name}</h3>
              <Badge variant="secondary" className="uppercase tracking-wide">
                {notifier.type}
              </Badge>
            </div>
            <div className="mt-1 flex items-center gap-2 text-sm text-muted-foreground">
              <span
                className={`inline-flex h-2 w-2 rounded-full ${notifier.is_enabled ? 'bg-primary' : 'bg-muted-foreground/40'}`}
              />
              {notifier.is_enabled ? 'Active' : 'Disabled'}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setDeliveriesOpen((v) => !v)}
            aria-expanded={deliveriesOpen}
          >
            Deliveries
            {deliveriesOpen ? (
              <ChevronUp className="h-4 w-4" />
            ) : (
              <ChevronDown className="h-4 w-4" />
            )}
          </Button>
          <Button variant="outline" size="sm" onClick={onToggleEnabled} disabled={isToggling}>
            {notifier.is_enabled ? 'Disable' : 'Enable'}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={onTest}
            disabled={isTesting || !notifier.is_enabled}
          >
            {isTesting ? (
              <Activity className="h-4 w-4 animate-spin" />
            ) : (
              <Send className="h-4 w-4" />
            )}
            Test
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Delete ${notifier.name}`}
            onClick={onDelete}
            disabled={isDeleting}
            className="text-muted-foreground hover:text-destructive"
          >
            <Trash2 className="h-4 w-4" />
          </Button>
        </div>
      </CardContent>
      {deliveriesOpen && (
        <CardContent className="border-t pt-4">
          {deliveriesLoading ? (
            <p className="text-sm text-muted-foreground">Loading deliveries…</p>
          ) : !deliveries || deliveries.items.length === 0 ? (
            <p className="text-sm text-muted-foreground">No deliveries yet.</p>
          ) : (
            <ul className="space-y-1.5 text-sm">
              {deliveries.items.map((d) => (
                <li key={d.id} className="flex items-center justify-between gap-2">
                  <span className="text-muted-foreground">
                    {d.created_at ? new Date(d.created_at).toLocaleString() : '—'}
                  </span>
                  <Badge variant={d.status === 'delivered' ? 'secondary' : 'outline'}>
                    {d.status}
                  </Badge>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      )}
    </Card>
  )
}

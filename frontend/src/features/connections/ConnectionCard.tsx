import type { ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import type { Connection } from '@/generated/models'
import { ConnectionStatusBadge } from './ConnectionStatusBadge'
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardAction,
  CardContent,
  CardFooter,
} from '@/components/ui/card'
import { Button } from '@/components/ui/button'

export function ConnectionCard({
  connection,
  onSync,
  onReauthorize,
  isReauthorizing = false,
  footer,
}: {
  connection: Connection
  onSync?: () => void
  // Phase G task 4 fix: surfaces re-authorization inline on the connections list, not just the
  // detail page — gated on `auth_status !== 'connected'` (see useConnections.ts).
  onReauthorize?: () => void
  isReauthorizing?: boolean
  // When provided, replaces the default footer buttons (e.g. the detail page swaps in
  // the source-configuration section in place of the redundant "View details" link).
  footer?: ReactNode
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <Link
            to="/connections/$connectionId"
            params={{ connectionId: connection.id }}
            className="hover:text-primary hover:underline"
          >
            {connection.display_name || connection.provider_type}
          </Link>
        </CardTitle>
        <CardDescription>
          {connection.provider_type} - {connection.id}
        </CardDescription>
        <CardAction>
          <ConnectionStatusBadge status={connection.status} />
        </CardAction>
      </CardHeader>
      <CardContent>
        <dl className="grid gap-2 text-sm">
          <div className="flex justify-between gap-3">
            <dt className="text-muted-foreground">Auth</dt>
            <dd className="text-foreground">{connection.auth_status}</dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-muted-foreground">Consent</dt>
            <dd className="text-foreground">{connection.consent_expires_at || '—'}</dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-muted-foreground">Last sync</dt>
            <dd className="text-foreground">{connection.last_sync_at || 'Never'}</dd>
          </div>
        </dl>
      </CardContent>
      <CardFooter className={footer ? 'flex-col items-stretch gap-2' : 'gap-2'}>
        {footer ?? (
          <>
            <Button asChild variant="outline" size="sm">
              <Link to="/connections/$connectionId" params={{ connectionId: connection.id }}>
                View details
              </Link>
            </Button>
            {onSync ? (
              <Button variant="outline" size="sm" onClick={onSync} type="button">
                Run sync
              </Button>
            ) : null}
            {onReauthorize && connection.auth_status !== 'connected' ? (
              <Button
                variant="outline"
                size="sm"
                onClick={onReauthorize}
                disabled={isReauthorizing}
                type="button"
              >
                {isReauthorizing ? 'Redirecting…' : 'Re-authorize'}
              </Button>
            ) : null}
          </>
        )}
      </CardFooter>
    </Card>
  )
}

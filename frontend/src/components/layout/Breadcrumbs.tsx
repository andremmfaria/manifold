import { Fragment } from 'react'
import { Link, useRouterState } from '@tanstack/react-router'
import { ChevronRight, Home } from 'lucide-react'

// Maps a path segment to its human label. Segments not listed fall back to
// title-case, unless the segment looks like a dynamic route id (see labelFor).
const SEGMENT_LABELS: Record<string, string> = {
  connections: 'Connections',
  connect: 'Connect',
  accounts: 'Accounts',
  transactions: 'Transactions',
  alarms: 'Alarms',
  new: 'New',
  notifiers: 'Notifiers',
  cards: 'Cards',
  'direct-debits': 'Direct debits',
  'standing-orders': 'Standing orders',
  settings: 'Settings',
  users: 'Users',
  access: 'Access',
  sessions: 'Sessions',
  email: 'Email',
  security: 'Security',
}

// A segment that looks like an id (UUID, or any run containing a digit) is a
// route param (account/connection/alarm id, etc.) — shown verbatim so the value
// stays recognizable. Anything else unmapped is a route slug we forgot to label;
// title-case it instead of leaking a raw kebab-case path segment into the crumb.
function looksLikeId(segment: string): boolean {
  return /\d/.test(segment) || /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(segment)
}

function titleCase(segment: string): string {
  return segment
    .split('-')
    .map((word) => (word ? word[0].toUpperCase() + word.slice(1) : word))
    .join(' ')
}

function labelFor(segment: string): string {
  if (SEGMENT_LABELS[segment]) return SEGMENT_LABELS[segment]
  if (looksLikeId(segment)) return segment
  return titleCase(segment)
}

export function Breadcrumbs() {
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const segments = pathname.split('/').filter(Boolean)

  // Build cumulative paths so each crumb links to its own level.
  const crumbs = segments.map((segment, i) => ({
    label: labelFor(segment),
    to: '/' + segments.slice(0, i + 1).join('/'),
  }))

  return (
    <nav aria-label="Breadcrumb" className="border-b border-border bg-background px-6 py-3">
      <ol className="flex flex-wrap items-center gap-1.5 text-sm text-muted-foreground">
        <li className="flex items-center">
          <Link
            to="/"
            className="flex items-center gap-1.5 hover:text-foreground transition-colors"
          >
            <Home className="h-3.5 w-3.5" />
            <span>Overview</span>
          </Link>
        </li>
        {crumbs.map((crumb, i) => {
          const isLast = i === crumbs.length - 1
          return (
            <Fragment key={crumb.to}>
              <li aria-hidden="true" className="flex items-center">
                <ChevronRight className="h-3.5 w-3.5" />
              </li>
              <li className="flex items-center">
                {isLast ? (
                  <span className="font-medium text-foreground" aria-current="page">
                    {crumb.label}
                  </span>
                ) : (
                  <Link to={crumb.to} className="hover:text-foreground transition-colors">
                    {crumb.label}
                  </Link>
                )}
              </li>
            </Fragment>
          )
        })}
      </ol>
    </nav>
  )
}

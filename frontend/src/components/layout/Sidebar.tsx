import type { ComponentType } from 'react'
import { Link } from '@tanstack/react-router'
import {
  LayoutDashboard,
  Link as LinkIcon,
  Landmark,
  ArrowLeftRight,
  Bell,
  Send,
  CreditCard,
  Repeat,
  CalendarClock,
  SlidersHorizontal,
  PanelLeftClose,
} from 'lucide-react'
import { useAuth } from '@/features/auth/useAuth'
import { useAlarms } from '@/features/alarms/useAlarms'
import { cn } from '@/lib/utils'

type NavItem = {
  to: string
  label: string
  icon: ComponentType<{ className?: string }>
  exact?: boolean
  badgeCount?: number
}

function NavLink({ item, collapsed }: { item: NavItem; collapsed: boolean }) {
  const Icon = item.icon
  const badge = item.badgeCount != null && item.badgeCount > 0 ? item.badgeCount : undefined
  return (
    <Link
      to={item.to}
      title={
        collapsed ? (badge != null ? `${item.label} (${badge} firing)` : item.label) : undefined
      }
      activeOptions={item.exact ? { exact: true } : undefined}
      activeProps={{ className: 'bg-accent text-accent-foreground' }}
      className={cn(
        'relative flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium text-foreground/80 transition-colors hover:bg-accent hover:text-accent-foreground',
        collapsed && 'justify-center px-0',
      )}
    >
      <Icon className="h-4 w-4 shrink-0" />
      {!collapsed && <span className="truncate">{item.label}</span>}
      {/* Comp hides the count entirely when collapsed (icon-only) rather than showing
          a dot — matched here rather than inventing a collapsed-state affordance. */}
      {!collapsed && badge != null && (
        <span className="ml-auto flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-destructive/10 px-1.5 text-[10px] font-bold text-destructive">
          {badge}
        </span>
      )}
    </Link>
  )
}

// Order + icons match the design comp: Overview, Transactions, Accounts, Cards,
// Connections, Alarms (firing badge), Notifiers, Direct debits, Standing orders.
const memberItems: NavItem[] = [
  { to: '/transactions', label: 'Transactions', icon: ArrowLeftRight },
  { to: '/accounts', label: 'Accounts', icon: Landmark },
  { to: '/cards', label: 'Cards', icon: CreditCard },
  { to: '/connections', label: 'Connections', icon: LinkIcon },
  { to: '/alarms', label: 'Alarms', icon: Bell },
  { to: '/notifiers', label: 'Notifiers', icon: Send },
  { to: '/direct-debits', label: 'Direct debits', icon: CalendarClock },
  { to: '/standing-orders', label: 'Standing orders', icon: Repeat },
]

function initialsFor(
  firstName: string | null,
  lastName: string | null,
  username: string | null,
): string {
  if (firstName && lastName) return `${firstName[0]}${lastName[0]}`.toUpperCase()
  if (username) return username.slice(0, 2).toUpperCase()
  return '?'
}

function nameFor(
  firstName: string | null,
  lastName: string | null,
  username: string | null,
): string {
  if (firstName && lastName) return `${firstName} ${lastName}`
  return username ?? 'User'
}

export function Sidebar({ collapsed, onToggle }: { collapsed: boolean; onToggle: () => void }) {
  const auth = useAuth()
  // Superadmin manages users/system only — no access to financial data (the financial
  // endpoints 403 for that role), so don't surface those links.
  const isSuperadmin = auth.role === 'superadmin'

  // Alarms endpoint 403s for superadmin (no financial-data access), so only fetch
  // the firing count for members — same query key/cache as the Alarms list page.
  const { data: alarmsData } = useAlarms(!isSuperadmin)
  const firingCount = alarmsData?.filter((a) => a.state === 'firing').length ?? 0

  return (
    <aside
      className={cn(
        'flex min-h-screen shrink-0 flex-col border-r border-border bg-sidebar transition-[width] duration-200',
        collapsed ? 'w-16' : 'w-64',
      )}
    >
      {/* Brand + collapse toggle (h-16 matches the top bar so they line up).
          Expanded: logo + wordmark on the left, collapse button on the right.
          Collapsed: the logo itself becomes the expand toggle — no stacked button. */}
      <div className="flex h-16 items-center justify-between border-b border-border px-3">
        {collapsed ? (
          <button
            type="button"
            onClick={onToggle}
            aria-label="Expand sidebar"
            title="Expand sidebar"
            className="mx-auto rounded-md p-1 transition-colors hover:bg-accent"
          >
            <img alt="Manifold" className="h-8 w-8" src="/logo.svg" />
          </button>
        ) : (
          <>
            <div className="flex items-center gap-2">
              <img alt="Manifold" className="h-8 w-8" src="/logo.svg" />
              <span className="font-semibold text-foreground">Manifold</span>
            </div>
            <button
              type="button"
              onClick={onToggle}
              aria-label="Collapse sidebar"
              title="Collapse sidebar"
              className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
            >
              <PanelLeftClose className="h-4 w-4" />
            </button>
          </>
        )}
      </div>

      <nav className="flex-1 space-y-0.5 overflow-y-auto p-3">
        <NavLink
          item={{ to: '/', label: 'Overview', icon: LayoutDashboard, exact: true }}
          collapsed={collapsed}
        />
        {/* Superadmin has no financial-data access (see role comment above), so the
            financial nav items aren't shown for that role — matches existing RBAC,
            unchanged by this shell pass. */}
        {!isSuperadmin &&
          memberItems.map((item) => (
            <NavLink
              key={item.to}
              item={item.to === '/alarms' ? { ...item, badgeCount: firingCount } : item}
              collapsed={collapsed}
            />
          ))}
      </nav>

      {/* Footer: single Settings entry (comp) — replaces the previously scattered
          Access/Users/Email/Security/Sessions nav links; navigates to the existing
          /settings index route, which redirects per role (users vs access). */}
      <div className="border-t border-border p-3">
        <NavLink
          item={{ to: '/settings', label: 'Settings', icon: SlidersHorizontal }}
          collapsed={collapsed}
        />
        <div
          className={cn('flex items-center gap-2.5 px-3 py-2', collapsed && 'justify-center px-0')}
        >
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-secondary text-xs font-semibold text-foreground">
            {initialsFor(auth.firstName, auth.lastName, auth.username)}
          </div>
          {!collapsed && (
            <div className="min-w-0">
              <div className="truncate text-sm font-medium leading-tight text-foreground">
                {nameFor(auth.firstName, auth.lastName, auth.username)}
              </div>
              <div className="text-xs text-muted-foreground">
                {isSuperadmin ? 'Administrator' : 'User'}
              </div>
            </div>
          )}
        </div>
      </div>
    </aside>
  )
}

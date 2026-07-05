import { useNavigate, useRouterState } from '@tanstack/react-router'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useAuth } from '@/features/auth/useAuth'

// Comp's tabbed Settings page (plan §8 Phase 4 / §4): Personal + Admin (superadmin-gated)
// groups, each with its own sub-tab strip. Sub-tabs are real routes (not client-side-only
// panels) so each keeps its own beforeLoad guard and is directly linkable/bookmarkable.

const PERSONAL_TABS = [
  { key: 'profile', label: 'Profile', to: '/settings/personal/profile' },
  { key: 'preferences', label: 'Preferences', to: '/settings/personal/preferences' },
  { key: 'notifications', label: 'Notifications', to: '/settings/personal/notifications' },
  { key: 'security', label: 'Security', to: '/settings/personal/security' },
  { key: 'sharing', label: 'Sharing', to: '/settings/personal/sharing' },
] as const

const ADMIN_TABS = [
  { key: 'users', label: 'Users', to: '/settings/admin/users' },
  { key: 'email', label: 'Email', to: '/settings/admin/email' },
  { key: 'providers', label: 'Providers', to: '/settings/admin/providers' },
  { key: 'security-policy', label: 'Security policy', to: '/settings/admin/security-policy' },
  { key: 'jobs', label: 'Jobs', to: '/settings/admin/jobs' },
  { key: 'audit-log', label: 'Audit log', to: '/settings/admin/audit-log' },
  { key: 'instance', label: 'Instance', to: '/settings/admin/instance' },
] as const

export function SettingsTabs({ section }: { section: 'personal' | 'admin' }) {
  const auth = useAuth()
  const navigate = useNavigate()
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const isSuperadmin = auth.role === 'superadmin'

  const items = section === 'personal' ? PERSONAL_TABS : ADMIN_TABS
  const activeKey = items.find((t) => pathname.startsWith(t.to))?.key ?? items[0].key

  return (
    <div className="space-y-3">
      {/* Group switcher — only superadmins have both groups; members only ever see Personal,
          so the switcher itself would be pointless noise for them (single-option control). */}
      {isSuperadmin && (
        <Tabs
          value={section}
          onValueChange={(v) =>
            void navigate({ to: v === 'admin' ? '/settings/admin' : '/settings/personal' })
          }
        >
          <TabsList variant="line">
            <TabsTrigger value="personal">Personal</TabsTrigger>
            <TabsTrigger value="admin">Admin</TabsTrigger>
          </TabsList>
        </Tabs>
      )}

      <Tabs
        value={activeKey}
        onValueChange={(v) => {
          const target = items.find((t) => t.key === v)
          if (target) void navigate({ to: target.to })
        }}
      >
        <TabsList className="h-auto flex-wrap justify-start">
          {items.map((t) => (
            <TabsTrigger key={t.key} value={t.key}>
              {t.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
    </div>
  )
}

import type { ComponentType } from 'react'
import { Moon, Sun, Monitor } from 'lucide-react'
import { useAuth } from '@/features/auth/useAuth'
import { useTheme, type ThemeMode } from '@/features/theme/ThemeProvider'
import { cn } from '@/lib/utils'

const THEME_OPTIONS: {
  value: ThemeMode
  label: string
  icon: ComponentType<{ className?: string }>
}[] = [
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'system', label: 'System', icon: Monitor },
  { value: 'dark', label: 'Dark', icon: Moon },
]

// 3-segment Light/System/Dark control (comp), replacing the old single-button cycle.
function ThemeToggle() {
  const { theme, setTheme } = useTheme()

  return (
    <div
      role="group"
      aria-label="Theme"
      className="flex items-center gap-0.5 rounded-lg bg-secondary p-0.5"
    >
      {THEME_OPTIONS.map(({ value, label, icon: Icon }) => {
        const active = theme === value
        return (
          <button
            key={value}
            type="button"
            aria-label={label}
            aria-pressed={active}
            title={label}
            onClick={() => setTheme(value)}
            className={cn(
              'flex h-7 w-7 items-center justify-center rounded-md transition-colors',
              active
                ? 'bg-background text-foreground shadow-sm'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <Icon className="h-3.5 w-3.5" />
          </button>
        )
      })}
    </div>
  )
}

export function TopBar() {
  const auth = useAuth()
  return (
    <header className="flex h-16 items-center justify-end gap-2 border-b border-border bg-background px-6">
      {auth.username && <span className="text-sm text-muted-foreground">{auth.username}</span>}
      <ThemeToggle />
      <button
        className="rounded-md border border-border px-3 py-1.5 text-sm text-foreground hover:bg-accent transition-colors"
        onClick={() => {
          void auth.logout()
        }}
        type="button"
      >
        Logout
      </button>
    </header>
  )
}

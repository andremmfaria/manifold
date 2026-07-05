import { useState } from 'react'
import { createRoute, redirect, useNavigate } from '@tanstack/react-router'
import { Hash, Link2, Mail, Send } from 'lucide-react'
import { AppShell } from '@/components/layout/AppShell'
import type { AuthContextValue } from '@/features/auth/AuthProvider'
import { useCreateNotifier } from '@/features/notifiers/useNotifiers'
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { rootRoute } from '../__root'

export const notifiersNewRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/notifiers/new',
  beforeLoad: ({
    context,
    location,
  }: {
    context: { auth: AuthContextValue }
    location: { href: string }
  }) => {
    if (!context.auth.isAuthenticated)
      throw redirect({ to: '/login', search: { redirect: location.href } })
  },
  component: NewNotifierPage,
})

type ChannelType = 'email' | 'slack' | 'telegram' | 'webhook'

type ChannelField = {
  key: string
  label: string
  placeholder: string
  type?: string
  optional?: boolean
}

// Channel tiles (comp pattern: 2x2 icon tiles + a field group scoped to the
// selected channel). Field keys/requiredness mirror the backend's
// validate_config() per notifier type exactly (see
// backend/src/manifold/notifiers/{email,slack,telegram,webhook}.py) so the
// structured form submits a config payload the API accepts without a
// generic JSON textarea.
const CHANNELS: {
  value: ChannelType
  label: string
  icon: typeof Mail
  fields: ChannelField[]
}[] = [
  {
    value: 'email',
    label: 'Email',
    icon: Mail,
    fields: [
      { key: 'to_address', label: 'Email address', placeholder: 'you@example.com', type: 'email' },
    ],
  },
  {
    value: 'slack',
    label: 'Slack webhook',
    icon: Hash,
    fields: [
      {
        key: 'webhook_url',
        label: 'Webhook URL',
        placeholder: 'https://hooks.slack.com/services/…',
      },
      { key: 'channel', label: 'Channel', placeholder: '#alerts', optional: true },
    ],
  },
  {
    value: 'telegram',
    label: 'Telegram bot',
    icon: Send,
    fields: [
      { key: 'bot_token', label: 'Bot token', placeholder: '123456:ABC-DEF…' },
      { key: 'chat_id', label: 'Chat ID', placeholder: 'e.g. 4821' },
    ],
  },
  {
    value: 'webhook',
    label: 'Generic webhook',
    icon: Link2,
    fields: [
      { key: 'url', label: 'Endpoint URL', placeholder: 'https://example.com/hooks/manifold' },
    ],
  },
]

function NewNotifierPage() {
  const navigate = useNavigate()
  const { mutateAsync: createNotifier, isPending } = useCreateNotifier()

  const [name, setName] = useState('')
  const [type, setType] = useState<ChannelType>('email')
  // Config values are kept per-channel so switching tiles doesn't discard input.
  const [values, setValues] = useState<Record<ChannelType, Record<string, string>>>({
    email: {},
    slack: {},
    telegram: {},
    webhook: {},
  })
  const [error, setError] = useState('')

  const current = CHANNELS.find((c) => c.value === type)!
  const currentValues = values[type]

  function setField(key: string, value: string) {
    setValues((prev) => ({ ...prev, [type]: { ...prev[type], [key]: value } }))
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')

    if (!name.trim()) {
      setError('Notifier name is required')
      return
    }
    const missing = current.fields.filter((f) => !f.optional && !currentValues[f.key]?.trim())
    if (missing.length > 0) {
      setError(`${missing[0].label} is required`)
      return
    }

    const config: Record<string, string> = {}
    for (const field of current.fields) {
      const v = currentValues[field.key]?.trim()
      if (v) config[field.key] = v
    }

    try {
      await createNotifier({
        name: name.trim(),
        type,
        config,
        is_enabled: true,
      })
      navigate({ to: '/notifiers' })
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to create notifier')
    }
  }

  return (
    <AppShell>
      <div className="space-y-6 p-6 max-w-2xl mx-auto">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">Add notifier</h1>
          <p className="mt-1 text-muted-foreground">Create a delivery channel for firing alarms.</p>
        </div>

        <Card>
          <CardHeader>
            <CardTitle>Notifier details</CardTitle>
            <CardDescription>
              Fires for every alarm that transitions to FIRING. Enabled by default — send a test
              from the Notifiers page.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSubmit} className="space-y-5">
              {error && (
                <div className="p-3 bg-destructive/10 text-destructive text-sm rounded-lg border border-destructive/20">
                  {error}
                </div>
              )}

              <div className="space-y-2">
                <Label htmlFor="notifier-name">Name</Label>
                <Input
                  id="notifier-name"
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Work Email, On-Call Slack"
                />
              </div>

              <div className="space-y-2">
                <Label>Channel</Label>
                <div className="grid grid-cols-2 gap-2">
                  {CHANNELS.map(({ value, label, icon: Icon }) => {
                    const selected = value === type
                    return (
                      <button
                        key={value}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => setType(value)}
                        className={cn(
                          'flex items-center gap-2.5 rounded-lg border px-3 py-2.5 text-left transition-colors',
                          selected
                            ? 'border-primary/55 bg-primary/[0.07]'
                            : 'border-border hover:bg-accent',
                        )}
                      >
                        <span
                          className={cn(
                            'flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-secondary',
                            selected ? 'text-primary' : 'text-muted-foreground',
                          )}
                        >
                          <Icon className="h-4 w-4" strokeWidth={1.5} />
                        </span>
                        <span className="text-sm font-medium text-foreground">{label}</span>
                      </button>
                    )
                  })}
                </div>
              </div>

              <div className="space-y-4">
                {current.fields.map((field) => (
                  <div key={field.key} className="space-y-2">
                    <Label htmlFor={`notifier-${field.key}`}>
                      {field.label}
                      {field.optional && (
                        <span className="ml-1 font-normal text-muted-foreground">(optional)</span>
                      )}
                    </Label>
                    <Input
                      id={`notifier-${field.key}`}
                      type={field.type ?? 'text'}
                      required={!field.optional}
                      value={currentValues[field.key] ?? ''}
                      onChange={(e) => setField(field.key, e.target.value)}
                      placeholder={field.placeholder}
                    />
                  </div>
                ))}
              </div>

              <div className="flex justify-end gap-3 pt-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => navigate({ to: '/notifiers' })}
                >
                  Cancel
                </Button>
                <Button type="submit" disabled={isPending}>
                  {isPending ? 'Saving…' : 'Add notifier'}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      </div>
    </AppShell>
  )
}

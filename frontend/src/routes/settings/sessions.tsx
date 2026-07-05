import { createRoute, redirect } from '@tanstack/react-router'
import { rootRoute } from '../__root'
import { AppShell } from '@/components/layout/AppShell'
import { SettingsTabs } from '@/components/layout/SettingsTabs'
import type { AuthContextValue } from '@/features/auth/AuthProvider'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { FormEvent, useState } from 'react'
import { startRegistration } from '@simplewebauthn/browser'
import { QRCodeSVG } from 'qrcode.react'
import { client } from '@/api/client'
import { Skeleton } from '@/components/ui/skeleton'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Monitor, Smartphone, Globe } from 'lucide-react'
import {
  useGetTwoFactorStatus,
  useListWebauthnCredentials,
  getGetTwoFactorStatusQueryKey,
  getListWebauthnCredentialsQueryKey,
  enrollTotp,
  confirmTotp,
  disableTotp,
  regenerateRecoveryCodes,
  webauthnRegisterOptions,
  webauthnRegisterVerify,
  deleteWebauthnCredential,
} from '@/generated/two-factor/two-factor'

// Moved from the old standalone `/settings/sessions` route into the Personal > Security tab
// (plan §8 Phase 4 item 4) — combined here with a passkeys/2FA stub (I.4). This existing
// active-sessions feature is kept fully functional, unchanged.
export const settingsSessionsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings/personal/security',
  beforeLoad: ({
    context,
    location,
  }: {
    context: { auth: AuthContextValue }
    location: { href: string }
  }) => {
    if (!context.auth.isAuthenticated)
      throw redirect({ to: '/login', search: { redirect: location.href } })
    if (context.auth.mustChangePassword) throw redirect({ to: '/change-password' })
  },
  component: SessionsPage,
})

interface Session {
  id: string
  user_agent: string
  created_at: string
  last_seen_at: string
  is_current: boolean
}

function getDeviceIcon(userAgent: string) {
  const ua = userAgent.toLowerCase()
  if (ua.includes('mobile') || ua.includes('android') || ua.includes('iphone')) {
    return <Smartphone className="h-5 w-5 text-muted-foreground" />
  }
  if (ua.includes('mac') || ua.includes('windows') || ua.includes('linux')) {
    return <Monitor className="h-5 w-5 text-muted-foreground" />
  }
  return <Globe className="h-5 w-5 text-muted-foreground" />
}

function parseUserAgent(userAgent: string) {
  // Simple heuristic parsing
  const ua = userAgent.toLowerCase()
  let browser = 'Unknown Browser'
  let os = 'Unknown OS'

  if (ua.includes('firefox')) browser = 'Firefox'
  else if (ua.includes('chrome')) browser = 'Chrome'
  else if (ua.includes('safari')) browser = 'Safari'
  else if (ua.includes('edge')) browser = 'Edge'

  if (ua.includes('windows')) os = 'Windows'
  else if (ua.includes('mac')) os = 'macOS'
  else if (ua.includes('linux')) os = 'Linux'
  else if (ua.includes('android')) os = 'Android'
  else if (ua.includes('iphone') || ua.includes('ipad')) os = 'iOS'

  return `${browser} on ${os}`
}

function SessionsPage() {
  const queryClient = useQueryClient()

  const {
    data: sessions,
    isLoading,
    error,
  } = useQuery<Session[]>({
    queryKey: ['sessions'],
    queryFn: () => client.get('/api/v1/auth/sessions').then((res) => res.data),
  })

  const revokeSession = useMutation({
    mutationFn: (sessionId: string) => client.delete(`/api/v1/auth/sessions/${sessionId}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['sessions'] })
    },
  })

  const revokeOthers = useMutation({
    mutationFn: () => client.post('/api/v1/auth/sessions/revoke-others', {}),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['sessions'] })
    },
  })

  const activeSessions = sessions?.filter((s) => !s.is_current) || []
  const currentSession = sessions?.find((s) => s.is_current)

  return (
    <AppShell>
      <div className="p-6 max-w-4xl mx-auto space-y-8">
        <div>
          <h2 className="text-2xl font-semibold tracking-tight text-foreground">Settings</h2>
          <p className="mt-1 text-muted-foreground">Manage your personal account settings.</p>
        </div>
        <SettingsTabs section="personal" />

        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-2xl font-semibold tracking-tight text-foreground">
              Active Sessions
            </h2>
            <p className="mt-1 text-muted-foreground">
              Manage the devices that are currently logged in to your account.
            </p>
          </div>
          {activeSessions.length > 0 && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => revokeOthers.mutate()}
              disabled={revokeOthers.isPending}
            >
              Sign out of all other devices
            </Button>
          )}
        </div>

        {error && (
          <div className="rounded-lg bg-destructive/10 border border-destructive/20 p-4 text-sm text-destructive">
            Failed to load sessions
          </div>
        )}

        {isLoading ? (
          <div className="space-y-4">
            <Skeleton className="h-24 w-full rounded-xl" />
            <Skeleton className="h-24 w-full rounded-xl" />
          </div>
        ) : (
          <div className="space-y-4">
            {currentSession && (
              <Card className="border-primary/30 bg-primary/5 dark:bg-primary/10">
                <CardContent className="pt-4">
                  <div className="flex items-start gap-4">
                    <div className="rounded-full bg-primary/10 p-2.5 shrink-0">
                      {getDeviceIcon(currentSession.user_agent)}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <p className="font-medium text-foreground">
                          {parseUserAgent(currentSession.user_agent)}
                        </p>
                        <Badge variant="default" className="text-xs">
                          Current Device
                        </Badge>
                      </div>
                      <p className="mt-1 text-sm text-muted-foreground font-mono truncate">
                        {currentSession.user_agent}
                      </p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        Signed in: {new Date(currentSession.created_at).toLocaleString()}
                      </p>
                    </div>
                  </div>
                </CardContent>
              </Card>
            )}

            {activeSessions.map((session) => (
              <Card key={session.id}>
                <CardContent className="pt-4">
                  <div className="flex items-start justify-between gap-4">
                    <div className="flex items-start gap-4 min-w-0">
                      <div className="rounded-full bg-muted p-2.5 shrink-0">
                        {getDeviceIcon(session.user_agent)}
                      </div>
                      <div className="min-w-0">
                        <p className="font-medium text-foreground">
                          {parseUserAgent(session.user_agent)}
                        </p>
                        <p className="mt-1 text-sm text-muted-foreground font-mono truncate">
                          {session.user_agent}
                        </p>
                        <div className="mt-2 flex items-center gap-4 text-xs text-muted-foreground flex-wrap">
                          <span>
                            Signed in: {new Date(session.created_at).toLocaleDateString()}
                          </span>
                          <span>
                            Last active: {new Date(session.last_seen_at).toLocaleString()}
                          </span>
                        </div>
                      </div>
                    </div>
                    <Button
                      variant="destructive"
                      size="sm"
                      onClick={() => revokeSession.mutate(session.id)}
                      disabled={revokeSession.isPending}
                      className="shrink-0"
                    >
                      Sign out
                    </Button>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        )}

        <TwoFactorSection />
      </div>
    </AppShell>
  )
}

/**
 * Phase I.4 (`.plans/redesign/passkeys-2fa-design.md`): TOTP enroll/disable/recovery-codes +
 * WebAuthn/passkey register/list/delete, replacing the prior stub. Every state-changing
 * operation here is step-up gated server-side (`current_password` re-check) -- this component's
 * inline password prompts exist because the backend requires it, not as extra client-side
 * friction of its own invention.
 */
function TwoFactorSection() {
  const queryClient = useQueryClient()
  const { data: statusResult, isLoading: statusLoading } = useGetTwoFactorStatus()
  const status = statusResult?.status === 200 ? statusResult.data : undefined

  function invalidateStatus() {
    queryClient.invalidateQueries({ queryKey: getGetTwoFactorStatusQueryKey() })
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-semibold tracking-tight text-foreground">
          Two-factor authentication
        </h2>
        <p className="mt-1 text-muted-foreground">
          Add an authenticator app or a passkey as a second factor at login.
        </p>
      </div>

      <Card>
        <CardContent className="p-4 space-y-4">
          <CardTitle className="text-base">Authenticator app (TOTP)</CardTitle>
          {statusLoading ? (
            <Skeleton className="h-10 w-full" />
          ) : status?.totp_enabled ? (
            <TotpEnabledPanel
              recoveryCodesRemaining={status.recovery_codes_remaining}
              onChanged={invalidateStatus}
            />
          ) : (
            <TotpEnrollPanel onConfirmed={invalidateStatus} />
          )}
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-4 space-y-4">
          <CardTitle className="text-base">Passkeys</CardTitle>
          <WebauthnPanel />
        </CardContent>
      </Card>
    </div>
  )
}

/** Inline re-auth prompt shared by every step-up-gated action below -- collects
 *  `current_password` and calls `onConfirmed` with it; the caller makes the actual API call. */
function StepUpPrompt({
  actionLabel,
  onConfirm,
  onCancel,
}: {
  actionLabel: string
  onConfirm: (password: string) => Promise<void>
  onCancel: () => void
}) {
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    setError(null)
    setSubmitting(true)
    try {
      await onConfirm(password)
    } catch {
      setError('Incorrect password.')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-3 rounded-lg border border-border p-3">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="step-up-password">Confirm your password to {actionLabel}</Label>
        <Input
          id="step-up-password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </div>
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={submitting || password.length === 0}>
          {submitting ? 'Confirming…' : 'Confirm'}
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  )
}

/** Shown once, right after `confirmTotp` -- the only moment these codes are ever visible. */
function RecoveryCodesReveal({ codes, onDismiss }: { codes: string[]; onDismiss: () => void }) {
  return (
    <div className="space-y-3 rounded-lg border border-border bg-muted/30 p-4">
      <p className="text-sm font-medium text-foreground">
        Save these recovery codes somewhere safe
      </p>
      <p className="text-xs text-muted-foreground">
        Each code can be used once to sign in if you lose access to your authenticator app. They
        will not be shown again.
      </p>
      <div className="grid grid-cols-2 gap-2 font-mono text-sm">
        {codes.map((code) => (
          <span key={code} className="rounded bg-background px-2 py-1 text-foreground">
            {code}
          </span>
        ))}
      </div>
      <Button size="sm" onClick={onDismiss}>
        I've saved these
      </Button>
    </div>
  )
}

function TotpEnrollPanel({ onConfirmed }: { onConfirmed: () => void }) {
  const [step, setStep] = useState<'idle' | 'password' | 'confirm' | 'recovery-codes'>('idle')
  const [otpauthUri, setOtpauthUri] = useState('')
  const [secret, setSecret] = useState('')
  const [code, setCode] = useState('')
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  async function onStepUp(password: string) {
    const res = await enrollTotp({ current_password: password })
    if (res.status !== 200) {
      throw new Error('enroll failed')
    }
    setOtpauthUri(res.data.otpauth_uri)
    setSecret(res.data.secret)
    setStep('confirm')
  }

  async function onConfirmCode(event: FormEvent) {
    event.preventDefault()
    setError(null)
    setSubmitting(true)
    try {
      const res = await confirmTotp({ code })
      if (res.status !== 200) {
        throw new Error('confirm failed')
      }
      setRecoveryCodes(res.data.recovery_codes)
      setStep('recovery-codes')
    } catch {
      setError('Invalid code — check your authenticator app and try again.')
    } finally {
      setSubmitting(false)
    }
  }

  if (step === 'idle') {
    return (
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">Not enabled.</p>
        <Button size="sm" onClick={() => setStep('password')}>
          Enable authenticator app
        </Button>
      </div>
    )
  }

  if (step === 'password') {
    return (
      <StepUpPrompt
        actionLabel="enable an authenticator app"
        onConfirm={onStepUp}
        onCancel={() => setStep('idle')}
      />
    )
  }

  if (step === 'confirm') {
    return (
      <div className="space-y-4">
        <div className="flex flex-col items-start gap-3 sm:flex-row sm:items-center">
          <div className="rounded-lg border border-border bg-white p-3">
            <QRCodeSVG value={otpauthUri} size={160} />
          </div>
          <div className="space-y-1">
            <p className="text-sm text-muted-foreground">
              Scan this with your authenticator app, or enter the code manually:
            </p>
            <p className="font-mono text-sm text-foreground">{secret}</p>
          </div>
        </div>
        <form onSubmit={onConfirmCode} className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="totp-confirm-code">6-digit code</Label>
            <Input
              id="totp-confirm-code"
              autoComplete="one-time-code"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="123456"
              className="w-40"
            />
          </div>
          {error ? <p className="text-sm text-destructive">{error}</p> : null}
          <div>
            <Button type="submit" size="sm" disabled={submitting || code.length === 0}>
              {submitting ? 'Confirming…' : 'Confirm and enable'}
            </Button>
          </div>
        </form>
      </div>
    )
  }

  return (
    <RecoveryCodesReveal
      codes={recoveryCodes}
      onDismiss={() => {
        setStep('idle')
        onConfirmed()
      }}
    />
  )
}

function TotpEnabledPanel({
  recoveryCodesRemaining,
  onChanged,
}: {
  recoveryCodesRemaining: number
  onChanged: () => void
}) {
  const [action, setAction] = useState<'none' | 'disable' | 'regenerate'>('none')
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null)

  async function onDisable(password: string) {
    const res = await disableTotp({ current_password: password })
    if (res.status !== 204) {
      throw new Error('disable failed')
    }
    setAction('none')
    onChanged()
  }

  async function onRegenerate(password: string) {
    const res = await regenerateRecoveryCodes({ current_password: password })
    if (res.status !== 200) {
      throw new Error('regenerate failed')
    }
    setRecoveryCodes(res.data.recovery_codes)
  }

  if (recoveryCodes) {
    return (
      <RecoveryCodesReveal
        codes={recoveryCodes}
        onDismiss={() => {
          setRecoveryCodes(null)
          setAction('none')
          onChanged()
        }}
      />
    )
  }

  if (action === 'disable') {
    return (
      <StepUpPrompt
        actionLabel="disable your authenticator app"
        onConfirm={onDisable}
        onCancel={() => setAction('none')}
      />
    )
  }

  if (action === 'regenerate') {
    return (
      <StepUpPrompt
        actionLabel="regenerate your recovery codes"
        onConfirm={onRegenerate}
        onCancel={() => setAction('none')}
      />
    )
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <Badge>Enabled</Badge>
        <p className="mt-1 text-sm text-muted-foreground">
          {recoveryCodesRemaining} recovery code{recoveryCodesRemaining === 1 ? '' : 's'} remaining.
        </p>
      </div>
      <div className="flex gap-2">
        <Button size="sm" variant="outline" onClick={() => setAction('regenerate')}>
          Regenerate recovery codes
        </Button>
        <Button size="sm" variant="destructive" onClick={() => setAction('disable')}>
          Disable
        </Button>
      </div>
    </div>
  )
}

function WebauthnPanel() {
  const queryClient = useQueryClient()
  const { data: credsResult, isLoading } = useListWebauthnCredentials()
  const credentials = credsResult?.status === 200 ? credsResult.data : []
  const [registering, setRegistering] = useState<'idle' | 'password' | 'pending'>('idle')
  const [error, setError] = useState<string | null>(null)

  function invalidate() {
    queryClient.invalidateQueries({ queryKey: getListWebauthnCredentialsQueryKey() })
  }

  async function onRegister(password: string) {
    setError(null)
    setRegistering('pending')
    try {
      const optionsRes = await webauthnRegisterOptions({ current_password: password })
      if (optionsRes.status === 503) {
        setError('Passkeys are not configured on this server yet.')
        setRegistering('idle')
        return
      }
      if (optionsRes.status !== 200) {
        throw new Error('options failed')
      }
      const credential = await startRegistration({
        optionsJSON: optionsRes.data.public_key as Parameters<
          typeof startRegistration
        >[0]['optionsJSON'],
      })
      const verifyRes = await webauthnRegisterVerify({
        challenge_id: optionsRes.data.challenge_id,
        credential,
      })
      if (verifyRes.status !== 200) {
        throw new Error('verify failed')
      }
      setRegistering('idle')
      invalidate()
    } catch {
      setError('Passkey registration failed or was cancelled.')
      setRegistering('idle')
    }
  }

  async function onDelete(id: string) {
    const res = await deleteWebauthnCredential(id)
    if (res.status !== 204) {
      return
    }
    invalidate()
  }

  return (
    <div className="space-y-4">
      {isLoading ? (
        <Skeleton className="h-10 w-full" />
      ) : credentials.length === 0 ? (
        <p className="text-sm text-muted-foreground">No passkeys registered.</p>
      ) : (
        <div className="divide-y divide-border rounded-lg border border-border">
          {credentials.map((cred) => (
            <div key={cred.id} className="flex items-center justify-between gap-3 p-3">
              <div>
                <p className="font-medium text-foreground">{cred.label ?? 'Passkey'}</p>
                <p className="text-xs text-muted-foreground">
                  {cred.device_type ?? 'unknown device'}
                  {cred.backed_up ? ' · synced' : ''} · added{' '}
                  {new Date(cred.created_at).toLocaleDateString()}
                  {cred.last_used_at
                    ? ` · last used ${new Date(cred.last_used_at).toLocaleDateString()}`
                    : ''}
                </p>
              </div>
              <Button size="sm" variant="destructive" onClick={() => void onDelete(cred.id)}>
                Remove
              </Button>
            </div>
          ))}
        </div>
      )}

      {registering === 'password' ? (
        <StepUpPrompt
          actionLabel="add a passkey"
          onConfirm={onRegister}
          onCancel={() => setRegistering('idle')}
        />
      ) : (
        <Button
          size="sm"
          variant="outline"
          onClick={() => setRegistering('password')}
          disabled={registering === 'pending'}
        >
          {registering === 'pending' ? 'Waiting for passkey…' : 'Add a passkey'}
        </Button>
      )}
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
    </div>
  )
}

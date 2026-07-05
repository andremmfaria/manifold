import { FormEvent, useState } from 'react'
import { createRoute, useNavigate, useSearch } from '@tanstack/react-router'
import { rootRoute } from './__root'
import { acceptInvite } from '@/generated/auth/auth'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Button } from '@/components/ui/button'

// Phase I.12 (plan §9 item 12): completes the email-invite flow. PUBLIC route -- the invitee has
// no session/cookie at all yet (backend/src/middleware/auth.ts's PUBLIC_ROUTES). No beforeLoad
// auth guard, unlike every other route in this app -- deliberately, this is the one page an
// anonymous prospective user can reach.
export const acceptInviteRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/accept-invite',
  validateSearch: (search: Record<string, unknown>) => ({
    token: typeof search.token === 'string' ? search.token : undefined,
  }),
  component: AcceptInvitePage,
})

function AcceptInvitePage() {
  const navigate = useNavigate()
  const { token } = useSearch({ from: acceptInviteRoute.id })
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [done, setDone] = useState(false)

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    if (!token) {
      setError('This invite link is missing its token.')
      return
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.')
      return
    }
    setError(null)
    setSubmitting(true)
    try {
      const result = await acceptInvite({ token, password })
      if (result.status === 204) {
        setDone(true)
      } else {
        setError('This invite link is invalid, expired, or has already been used.')
      }
    } catch {
      setError('This invite link is invalid, expired, or has already been used.')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-6 py-12">
      <div className="w-full max-w-[360px]">
        <div className="mb-8 flex items-center gap-2.5">
          <img src="/logo.svg" alt="Manifold logo" className="h-8 w-8" />
          <span className="text-lg font-semibold tracking-tight text-foreground">Manifold</span>
        </div>

        {done ? (
          <div className="space-y-4">
            <h1 className="text-2xl font-semibold tracking-tight text-foreground">
              You're all set
            </h1>
            <p className="text-sm text-muted-foreground">
              Your password has been set. You can now sign in.
            </p>
            <Button
              size="lg"
              className="w-full"
              onClick={() => void navigate({ to: '/login', search: { redirect: undefined } })}
            >
              Go to sign in
            </Button>
          </div>
        ) : (
          <>
            <div className="mb-6">
              <h1 className="text-2xl font-semibold tracking-tight text-foreground">
                Set your password
              </h1>
              <p className="mt-1 text-sm text-muted-foreground">
                Choose a password to finish setting up your account.
              </p>
            </div>
            <form onSubmit={onSubmit} className="flex flex-col gap-4">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="password">Password</Label>
                <Input
                  id="password"
                  type="password"
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="confirm-password">Confirm password</Label>
                <Input
                  id="confirm-password"
                  type="password"
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  required
                />
              </div>
              {error ? <p className="text-sm text-destructive">{error}</p> : null}
              <Button type="submit" size="lg" className="mt-1 w-full" disabled={submitting}>
                {submitting ? 'Setting password…' : 'Set password'}
              </Button>
            </form>
          </>
        )}
      </div>
    </div>
  )
}

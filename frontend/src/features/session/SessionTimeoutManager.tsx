import { useEffect, useRef, useState } from 'react'
import { useAuth } from '@/features/auth/AuthProvider'
import { heartbeat, extendSession } from '@/generated/auth/auth'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'

// The warning modal appears when this many seconds remain before session expiry.
const WARN_THRESHOLD_SECONDS = 60

// Throttle: at most one heartbeat call per this interval (ms).
const HEARTBEAT_THROTTLE_MS = 30_000

function formatCountdown(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  if (s < 60) return `${s}s`
  const mm = String(Math.floor(s / 60)).padStart(2, '0')
  const ss = String(s % 60).padStart(2, '0')
  return `${mm}:${ss}`
}

export function SessionTimeoutManager() {
  const { isAuthenticated, idleExpiresAt, logout, setIdleExpiry } = useAuth()

  const [modalOpen, setModalOpen] = useState(false)
  const [remaining, setRemaining] = useState<number>(Infinity)

  // Tracks when we last sent a heartbeat so we throttle activity events.
  const lastHeartbeatRef = useRef<number>(0)
  // Prevents issuing another extend call while one is in-flight.
  const extendingRef = useRef(false)

  // ── 1-second tick: compute remaining and decide whether to open the modal ──
  useEffect(() => {
    if (!isAuthenticated) return

    const id = setInterval(() => {
      if (!idleExpiresAt) return

      const secs = (new Date(idleExpiresAt).getTime() - Date.now()) / 1000

      setRemaining(secs)

      if (secs <= 0) {
        // Session expired — close modal and force logout.
        setModalOpen(false)
        void logout()
        return
      }

      if (secs <= WARN_THRESHOLD_SECONDS && !modalOpen) {
        setModalOpen(true)
      }
    }, 1000)

    return () => clearInterval(id)
    // modalOpen intentionally omitted: we only want to open from closed, not close from open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthenticated, idleExpiresAt, logout])

  // ── Activity listeners: send heartbeat when user is active, modal closed ──
  useEffect(() => {
    if (!isAuthenticated) return

    function handleActivity() {
      // While modal is open, suppress passive heartbeats — require explicit extend.
      if (modalOpen) return

      const now = Date.now()
      if (now - lastHeartbeatRef.current < HEARTBEAT_THROTTLE_MS) return

      lastHeartbeatRef.current = now
      heartbeat()
        .then((res) => {
          if (res.status === 200) {
            setIdleExpiry(res.data.idle_expires_in_seconds, res.data.idle_ttl_seconds)
          }
          // A non-200 (401/403) is non-fatal here — the countdown interval / route guards are
          // the safety net that will act on the underlying auth-state change.
        })
        .catch(() => {
          // Heartbeat failure is non-fatal — the countdown interval is the safety net.
        })
    }

    const events = ['mousemove', 'keydown', 'click', 'scroll', 'touchstart'] as const
    for (const ev of events) {
      window.addEventListener(ev, handleActivity, { passive: true })
    }
    return () => {
      for (const ev of events) {
        window.removeEventListener(ev, handleActivity)
      }
    }
  }, [isAuthenticated, modalOpen, setIdleExpiry])

  // ── Actions ──────────────────────────────────────────────────────────────────

  function handleExtend() {
    if (extendingRef.current) return
    extendingRef.current = true
    extendSession()
      .then((res) => {
        if (res.status === 200) {
          setIdleExpiry(res.data.idle_expires_in_seconds, res.data.idle_ttl_seconds)
          setModalOpen(false)
        }
        // A non-200 (401/403) leaves the modal open so the user can retry or log out.
      })
      .catch(() => {
        // Extend failed — leave modal open so the user can retry or logout.
      })
      .finally(() => {
        extendingRef.current = false
      })
  }

  function handleLogout() {
    setModalOpen(false)
    void logout()
  }

  if (!isAuthenticated || !idleExpiresAt) return null

  return (
    // onOpenChange is deliberately omitted (no prop passed) so outside-click / Escape
    // do not silently dismiss — the user must choose Stay or Log out.
    <Dialog open={modalOpen}>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>Session about to expire</DialogTitle>
          <DialogDescription>
            Your session will expire in{' '}
            <span className="font-semibold text-foreground tabular-nums">
              {formatCountdown(remaining)}
            </span>
            . Stay signed in or log out now.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={handleLogout}>
            Log out
          </Button>
          <Button onClick={handleExtend}>Continue session</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

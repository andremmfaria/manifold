// `src/lib/api-fetch.ts` is a module-level fetch mutator with no React/router context, so it
// cannot itself redirect a mid-session request that 403s with `must_change_password` (e.g. an
// admin flips the flag on the caller's account while they're already using the app). Instead it
// notifies through this tiny bus; `AuthProvider` subscribes and flips its `mustChangePassword`
// state, which `AppRouter`'s existing `router.invalidate()` effect (main.tsx) already turns into
// an immediate redirect via every route's `beforeLoad` guard — no new redirect mechanism needed,
// just a way to get the flag from the fetch layer into React state.
type Listener = () => void

const listeners = new Set<Listener>()

export function onMustChangePasswordDetected(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function notifyMustChangePasswordDetected(): void {
  for (const listener of listeners) listener()
}

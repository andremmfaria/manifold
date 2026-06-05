import { client } from './client'

export interface SessionSettings {
  idle_ttl_seconds: number
  updated_at: string | null
}

export interface IdleExpiry {
  idle_expires_at: string
  // Seconds remaining until idle expiry, per the server clock. Anchor the countdown to
  // this (now + seconds) rather than to idle_expires_at, to stay immune to clock skew.
  idle_expires_in_seconds: number
  idle_ttl_seconds: number
}

export const getSessionSettings = (): Promise<SessionSettings> =>
  client.get<SessionSettings>('/api/v1/session-settings').then((r) => r.data)

export const updateSessionSettings = (data: {
  idle_ttl_seconds: number
}): Promise<SessionSettings> =>
  client.put<SessionSettings>('/api/v1/session-settings', data).then((r) => r.data)

export const heartbeat = (): Promise<IdleExpiry> =>
  client.post<IdleExpiry>('/api/v1/auth/heartbeat').then((r) => r.data)

export const extend = (): Promise<IdleExpiry> =>
  client.post<IdleExpiry>('/api/v1/auth/extend').then((r) => r.data)

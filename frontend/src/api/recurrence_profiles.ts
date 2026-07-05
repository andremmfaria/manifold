/**
 * @deprecated Unused today (no consumers) and superseded by
 * `src/generated/recurrence-profiles/recurrence-profiles.ts`. Kept for rollback safety per the
 * plan.
 */
import { client } from './client'

export const getRecurrenceProfiles = (): Promise<any> =>
  client.get('/api/v1/recurrence-profiles').then((r) => r.data)

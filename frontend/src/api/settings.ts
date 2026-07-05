/**
 * @deprecated Unused today (no consumers) and superseded by `src/generated/settings/settings.ts`.
 * Kept for rollback safety per the plan.
 */
import { client } from './client'

export const getSettings = (): Promise<any> => client.get('/api/v1/settings').then((r) => r.data)

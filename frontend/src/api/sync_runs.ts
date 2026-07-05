/**
 * @deprecated Unused today (no consumers) and superseded by `src/generated/sync/sync.ts`. Kept
 * for rollback safety per the plan.
 */
import { client } from './client'

export const syncRunsApi = {
  async list() {
    const response = await client.get('/api/v1/sync-runs')
    return response.data
  },
}

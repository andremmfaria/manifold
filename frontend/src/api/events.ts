/**
 * @deprecated Unused today (no consumers) and superseded by `src/generated/events/events.ts`.
 * Kept for rollback safety per the plan.
 */
import { client } from './client'

export const eventsApi = {
  async list() {
    const response = await client.get('/api/v1/events')
    return response.data
  },
}

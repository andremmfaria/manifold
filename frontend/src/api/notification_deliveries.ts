/**
 * @deprecated Unused today (no consumers) and superseded by
 * `src/generated/notification-deliveries/notification-deliveries.ts`. Kept for rollback safety
 * per the plan.
 */
import { client } from './client'

export const getNotificationDeliveries = (): Promise<any> =>
  client.get('/api/v1/notification-deliveries').then((r) => r.data)

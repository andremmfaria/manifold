/**
 * @deprecated Phase G task 2: superseded by `src/generated/dashboard/dashboard.ts`. Kept for
 * rollback safety per the plan, not for new use.
 */
import { client } from './client'
import type { DashboardSummary } from '../types/dashboard'

export const getDashboardSummary = (): Promise<DashboardSummary> =>
  client.get('/api/v1/dashboard/summary').then((r) => r.data)

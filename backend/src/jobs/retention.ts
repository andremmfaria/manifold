import type { EntityManager } from "@mikro-orm/core";

import { AlarmEvaluationResult, NotificationDelivery } from "../entities/alarms.js";
import { Event } from "../entities/events.js";
import { OAuthState } from "../entities/oauth.js";
import { SyncRun } from "../entities/sync.js";

/**
 * Node port of `manifold.tasks.maintenance.run_data_retention_jobs`. None of these deletes touch
 * an encrypted column (`status`/`created_at`/`source_type`/`recorded_at`/`connection_id`/
 * `expires_at` are all plaintext), so unlike every other background job in this phase, this one
 * needs no `withUserDek`/`withMasterDek` wrapper at all -- a plain bulk `nativeDelete` per table,
 * matching Python's raw `delete(...)` statements exactly.
 *
 * **Deliberate fix, not a silent port (plan §8 Phase F2 task 4, C-7/round-4 finding)**: Python
 * filters `SyncRun.status != "in_progress"` -- but no code path ever sets that literal string
 * (real statuses are `queued`/`running`/`success`/`failed`), so the filter is a confirmed no-op
 * (`db-operation-inventory.md` golden fixture `j_retention_phantom_in_progress_filter`) and
 * in-flight syncs are NOT protected from deletion in the Python original. This port instead
 * excludes `status IN ('queued', 'running')` from deletion -- a genuine behavior improvement,
 * verified by golden test case 14 (retention cutoffs + NEW running-sync protection).
 */
export interface RetentionOptions {
  syncRunRetentionDays: number;
  notificationDeliveryRetentionDays: number;
  alarmEvaluationRetentionDays: number;
  eventRetentionDays: number;
}

export interface RetentionResult {
  sync_runs: number;
  notification_deliveries: number;
  alarm_evaluation_results: number;
  predicted_events: number;
  abandoned_oauth_states: number;
}

export async function runDataRetentionJobs(
  em: EntityManager,
  options: RetentionOptions,
  now: Date = new Date(),
): Promise<RetentionResult> {
  const results: RetentionResult = {
    sync_runs: 0,
    notification_deliveries: 0,
    alarm_evaluation_results: 0,
    predicted_events: 0,
    abandoned_oauth_states: 0,
  };

  if (options.syncRunRetentionDays > 0) {
    const cutoff = daysAgo(now, options.syncRunRetentionDays);
    results.sync_runs = await em.nativeDelete(SyncRun, {
      createdAt: { $lt: cutoff },
      status: { $nin: ["queued", "running"] },
    } as never);
  }

  if (options.notificationDeliveryRetentionDays > 0) {
    const cutoff = daysAgo(now, options.notificationDeliveryRetentionDays);
    results.notification_deliveries = await em.nativeDelete(NotificationDelivery, {
      createdAt: { $lt: cutoff },
    } as never);
  }

  if (options.alarmEvaluationRetentionDays > 0) {
    const cutoff = daysAgo(now, options.alarmEvaluationRetentionDays);
    results.alarm_evaluation_results = await em.nativeDelete(AlarmEvaluationResult, {
      createdAt: { $lt: cutoff },
    } as never);
  }

  if (options.eventRetentionDays > 0) {
    const cutoff = daysAgo(now, options.eventRetentionDays);
    results.predicted_events = await em.nativeDelete(Event, {
      sourceType: "predicted",
      recordedAt: { $lt: cutoff },
    } as never);
  }

  // Abandoned first-connect OAuth states: connection IS NULL means the user started an OAuth flow
  // but never completed consent (post-0009_oauth_state_preconnection invariant -- no
  // ProviderConnection row exists until the callback succeeds). Re-auth states (connection NOT
  // NULL) point at real connections and are left alone.
  results.abandoned_oauth_states = await em.nativeDelete(OAuthState, {
    connection: null,
    expiresAt: { $lt: now },
  } as never);

  return results;
}

function daysAgo(now: Date, days: number): Date {
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
}

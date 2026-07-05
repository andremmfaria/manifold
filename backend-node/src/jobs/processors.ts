import type { MikroORM } from "@mikro-orm/core";

import { withUserDek } from "../auth/dek.js";
import { RecurrenceDetector } from "../domain/recurrence.js";
import { shouldAutoSync, syncLockKey, SYNC_LOCK_TTL_SECONDS } from "../domain/sync-engine.js";
import type { SyncLock } from "../domain/sync-engine.js";
import { ProviderConnection } from "../entities/accounts.js";
import { NotifierDispatcher } from "../notifiers/dispatcher.js";
import { makeNotificationPayload } from "../notifiers/types.js";
import type { NotificationType } from "../notifiers/types.js";
import { evaluateAllActiveAlarms } from "./alarm-evaluation.js";
import type { JobsClient } from "./client.js";
import { runDataRetentionJobs } from "./retention.js";
import type { RetentionOptions, RetentionResult } from "./retention.js";
import { performSync, syncConnectionById } from "./sync-orchestration.js";

/**
 * The 7 job-processor bodies (plan §8 Phase F2 task 4), each a plain async function taking a
 * shared `JobProcessorContext` -- `worker.ts` dispatches to these by `job.name`; `client.ts`'s
 * inline-fallback caller (`jobs/inline-fallback.ts`) calls `syncConnection` directly, bypassing
 * BullMQ entirely, for the broker-down case (C-3).
 */
export interface JobProcessorContext {
  orm: MikroORM;
  secretKey: string;
  systemNotifierId?: string;
  jobsClient: JobsClient;
  syncLock: SyncLock;
}

/** `sync_all_connections` (cron: every 5 minutes). Port of `SyncEngine.sync_all_active`: iterates every
 *  active/inactive connection, skipping any whose `sync_interval` gates it out or whose Redis
 *  lock is already held by a concurrent sync. */
export async function syncAllConnections(ctx: JobProcessorContext): Promise<string[]> {
  const em = ctx.orm.em.fork();
  const rows = (await em
    .getConnection()
    .execute(
      "select id, user_id, last_sync_at, config from provider_connections where status in (?, ?)",
      ["active", "inactive"],
    )) as Array<{
    id: string;
    user_id: string;
    last_sync_at: string | Date | null;
    config: unknown;
  }>;

  const runIds: string[] = [];
  const now = new Date();
  for (const row of rows) {
    const lockKey = syncLockKey(String(row.id));
    const acquired = await ctx.syncLock.acquire(lockKey, SYNC_LOCK_TTL_SECONDS);
    if (!acquired) {
      continue;
    }
    try {
      const connection = await withUserDek(em, String(row.user_id), ctx.secretKey, (ownerEm) =>
        ownerEm.findOne(ProviderConnection, { id: row.id }),
      );
      if (connection === null) {
        continue;
      }
      const syncInterval = String(
        (connection.config as Record<string, unknown> | null)?.sync_interval ?? "",
      );
      const lastSyncAt = connection.lastSyncAt ?? null;
      if (!shouldAutoSync({ syncInterval, lastSyncAt, now })) {
        continue;
      }
      const run = await withUserDek(em, String(row.user_id), ctx.secretKey, async (ownerEm) => {
        const conn = await ownerEm.findOne(ProviderConnection, { id: row.id });
        return performSync({ em: ownerEm, connection: conn!, secretKey: ctx.secretKey });
      });
      runIds.push(String(run.id));
    } finally {
      await ctx.syncLock.release(lockKey);
    }
  }
  return runIds;
}

/** `sync_connection` (on-demand, manual). Port of `tasks/sync.py::sync_connection`. */
export async function syncConnection(
  ctx: JobProcessorContext,
  payload: { connectionId: string; syncRunId?: string },
): Promise<string> {
  const em = ctx.orm.em.fork();
  const run = await syncConnectionById(em, payload.connectionId, ctx.secretKey, payload.syncRunId);
  return String(run.id);
}

/** `evaluate_all_alarms` (cron: every 5 minutes). Port of `tasks/alarms.py::evaluate_all_alarms`. */
export async function evaluateAllAlarms(ctx: JobProcessorContext): Promise<void> {
  const em = ctx.orm.em.fork();
  await evaluateAllActiveAlarms(em, ctx.secretKey, ctx.jobsClient);
}

/** `detect_recurrence` (`0 3 * * *`). Port of `tasks/maintenance.py::detect_recurrence`. */
export async function detectRecurrence(ctx: JobProcessorContext): Promise<void> {
  const em = ctx.orm.em.fork();
  await new RecurrenceDetector(em, ctx.secretKey).detectForAllUsers();
}

/** `run_data_retention_jobs` (`0 4 * * *`). Port of `tasks/maintenance.py::run_data_retention_jobs`. */
export async function runDataRetention(
  ctx: JobProcessorContext,
  options: RetentionOptions,
): Promise<RetentionResult> {
  const em = ctx.orm.em.fork();
  return runDataRetentionJobs(em, options);
}

/** `dispatch_alarm_notifications` (on-demand, `attempts: 1`). Port of
 *  `tasks/notifications.py::dispatch_alarm_notifications`. */
export async function dispatchAlarmNotifications(
  ctx: JobProcessorContext,
  payload: { alarmFiringEventId: string },
): Promise<void> {
  const em = ctx.orm.em.fork();
  const dispatcher = new NotifierDispatcher(em, {
    secretKey: ctx.secretKey,
    systemNotifierId: ctx.systemNotifierId,
  });
  await dispatcher.dispatchForFiringEvent(payload.alarmFiringEventId);
}

/** `dispatch_system_notification` (on-demand, `attempts: 1`). Port of
 *  `tasks/notifications.py::dispatch_system_notification`. */
export async function dispatchSystemNotification(
  ctx: JobProcessorContext,
  payload: {
    notificationType: string;
    notifierIds: string[];
    ownerUserId: string;
    payloadDict: Record<string, unknown>;
  },
): Promise<void> {
  const em = ctx.orm.em.fork();
  const dispatcher = new NotifierDispatcher(em, {
    secretKey: ctx.secretKey,
    systemNotifierId: ctx.systemNotifierId,
  });
  const dict = payload.payloadDict;
  await dispatcher.dispatchSystemNotification({
    notificationType: payload.notificationType as NotificationType,
    notifierIds: payload.notifierIds,
    notifierOwnerUserId: payload.ownerUserId,
    affectedUserId: payload.ownerUserId,
    payload: makeNotificationPayload({
      type: dict.type as NotificationType,
      subject: String(dict.subject ?? ""),
      body: String(dict.body ?? ""),
      alarmId: (dict.alarm_id as string | null) ?? null,
      explanation: (dict.explanation as string | null) ?? null,
      metadata: (dict.metadata as Record<string, unknown>) ?? {},
    }),
  });
}

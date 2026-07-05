/**
 * Typed enqueue interface for the BullMQ jobs client (Phase F2.4, `backend/src/jobs/`). Per
 * the plan's C-6/C-1 wiring rule: "HTTP handlers and the evaluator do not talk to BullMQ
 * directly" -- they enqueue through this typed client instead. `dispatchAlarmNotifications`'s
 * shape is unchanged from the Phase E stub (the alarm evaluator and its tests already depend on
 * it); every other method here is new, additive surface for F1 handlers to enqueue manual sync,
 * evaluate-now, admin run-now, and system notifications without ever importing BullMQ.
 *
 * The real implementation (`BullMqJobsClient`, `queue.ts`'s `Queue`-backed producer) lives in this
 * same module so callers only ever import from `jobs/client.js`, never from `jobs/queue.js`
 * directly -- `queue.ts`/`worker.ts` are consumed by the `manifold-tasker` entrypoint only.
 */
import type { Queue } from "bullmq";

import { ON_DEMAND_JOB_NAMES } from "./job-names.js";

export interface DispatchAlarmNotificationsPayload {
  alarmFiringEventId: string;
}

export interface EnqueueSyncConnectionPayload {
  connectionId: string;
  /** Set when a `SyncRun` row already exists (e.g. the manual-sync handler pre-creates one to
   *  return its id in the 202 response) -- matches Python's `sync_connection.kiq(connection_id,
   *  str(run.id))` call sites in `api/connections.py`/`api/identities.py`. */
  syncRunId?: string;
}

export interface DispatchSystemNotificationPayload {
  notificationType: string;
  notifierIds: string[];
  ownerUserId: string;
  payloadDict: Record<string, unknown>;
}

export interface JobsClient {
  dispatchAlarmNotifications(payload: DispatchAlarmNotificationsPayload): Promise<void>;
  enqueueSyncConnection(payload: EnqueueSyncConnectionPayload): Promise<void>;
  dispatchSystemNotification(payload: DispatchSystemNotificationPayload): Promise<void>;
  /** Backs the admin/alarms "evaluate now" endpoints (`api/admin.py::run_evaluate_now`,
   *  `api/alarms.py`'s evaluate-now route) -- both just `.kiq()` the cron task on demand in
   *  Python; this is that same on-demand trigger via the queue. */
  triggerEvaluateAllAlarms(): Promise<void>;
  /** Backs the admin "run recurrence detection now" endpoint (`api/admin.py`). */
  triggerDetectRecurrence(): Promise<void>;
  /** Phase I.9 (plan §9 item 9): the 2 remaining cron jobs (of 4) that had no on-demand trigger
   *  before this item -- `detect_recurrence`/`evaluate_all_alarms` already had one each; this
   *  closes the gap so all 4 are triggerable the same way. No Python equivalent existed for
   *  these two either (verified: `api/admin.py` never exposed a manual-sync-all or
   *  manual-retention endpoint). */
  triggerSyncAllConnections(): Promise<void>;
  triggerRunDataRetentionJobs(): Promise<void>;
}

/**
 * Injectable no-op implementation: records every call instead of enqueueing anything, so tests
 * can assert an enqueue happened (golden case 24, and this phase's own queue-producer-wiring
 * tests) without a live Redis/BullMQ broker. Not suitable for production use.
 */
export class NoopJobsClient implements JobsClient {
  readonly calls: DispatchAlarmNotificationsPayload[] = [];
  readonly syncCalls: EnqueueSyncConnectionPayload[] = [];
  readonly systemNotificationCalls: DispatchSystemNotificationPayload[] = [];
  readonly evaluateNowCalls: number[] = [];
  readonly detectRecurrenceCalls: number[] = [];
  readonly syncAllConnectionsCalls: number[] = [];
  readonly runDataRetentionJobsCalls: number[] = [];

  async dispatchAlarmNotifications(payload: DispatchAlarmNotificationsPayload): Promise<void> {
    this.calls.push(payload);
  }

  async enqueueSyncConnection(payload: EnqueueSyncConnectionPayload): Promise<void> {
    this.syncCalls.push(payload);
  }

  async dispatchSystemNotification(payload: DispatchSystemNotificationPayload): Promise<void> {
    this.systemNotificationCalls.push(payload);
  }

  async triggerEvaluateAllAlarms(): Promise<void> {
    this.evaluateNowCalls.push(Date.now());
  }

  async triggerDetectRecurrence(): Promise<void> {
    this.detectRecurrenceCalls.push(Date.now());
  }

  async triggerSyncAllConnections(): Promise<void> {
    this.syncAllConnectionsCalls.push(Date.now());
  }

  async triggerRunDataRetentionJobs(): Promise<void> {
    this.runDataRetentionJobsCalls.push(Date.now());
  }
}

/**
 * Real BullMQ-backed implementation. `dispatch_alarm_notifications`/`dispatch_system_notification`
 * are added with `attempts: 1` (plan C-7 -- the dispatcher's own `MAX_ATTEMPTS=3` retry loop,
 * `notifiers/dispatcher.ts`, is the SOLE retry mechanism for these two job types; BullMQ must not
 * retry on top of it). The 4 cron jobs' `attempts` are left at BullMQ's default (unchanged
 * elsewhere, per the plan's own §11 risk note) -- this client only ever `.add()`s the 3 on-demand
 * jobs; the cron jobs are registered exclusively via `queue.ts`'s `upsertJobScheduler` calls in the
 * `manifold-tasker` entrypoint, never enqueued ad hoc here.
 */
export class BullMqJobsClient implements JobsClient {
  constructor(private readonly queue: Queue) {}

  async dispatchAlarmNotifications(payload: DispatchAlarmNotificationsPayload): Promise<void> {
    await this.queue.add(ON_DEMAND_JOB_NAMES[1], payload, { attempts: 1 });
  }

  async enqueueSyncConnection(payload: EnqueueSyncConnectionPayload): Promise<void> {
    await this.queue.add(ON_DEMAND_JOB_NAMES[0], payload);
  }

  async dispatchSystemNotification(payload: DispatchSystemNotificationPayload): Promise<void> {
    await this.queue.add(ON_DEMAND_JOB_NAMES[2], payload, { attempts: 1 });
  }

  async triggerEvaluateAllAlarms(): Promise<void> {
    await this.queue.add("evaluate_all_alarms", {});
  }

  async triggerDetectRecurrence(): Promise<void> {
    await this.queue.add("detect_recurrence", {});
  }

  async triggerSyncAllConnections(): Promise<void> {
    await this.queue.add("sync_all_connections", {});
  }

  async triggerRunDataRetentionJobs(): Promise<void> {
    await this.queue.add("run_data_retention_jobs", {});
  }
}

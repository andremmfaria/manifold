import { Worker } from "bullmq";
import type { Job } from "bullmq";

import { QUEUE_NAME } from "./job-names.js";
import * as processors from "./processors.js";
import type { JobProcessorContext } from "./processors.js";
import type { RedisConnectionOptions } from "./redis-connection.js";
import type { RetentionOptions } from "./retention.js";

export interface WorkerDependencies {
  ctx: JobProcessorContext;
  connection: RedisConnectionOptions;
  retentionOptions: RetentionOptions;
}

/**
 * Single BullMQ `Worker` dispatching every one of the 7 registered job names (plan §8 Phase F2
 * task 4) to its processor body (`processors.ts`). Mirrors Taskiq's single-process-handles-
 * every-`@broker.task` model -- Python doesn't split workers per queue label either (the `queue`
 * labels on `@broker.task` are informational/routing hints, not separate consumer processes).
 */
export function createWorker(deps: WorkerDependencies): Worker {
  const { ctx, connection, retentionOptions } = deps;

  return new Worker(
    QUEUE_NAME,
    async (job: Job) => {
      switch (job.name) {
        case "sync_all_connections":
          return processors.syncAllConnections(ctx);
        case "sync_connection":
          return processors.syncConnection(ctx, job.data);
        case "evaluate_all_alarms":
          return processors.evaluateAllAlarms(ctx);
        case "detect_recurrence":
          return processors.detectRecurrence(ctx);
        case "run_data_retention_jobs":
          return processors.runDataRetention(ctx, retentionOptions);
        case "dispatch_alarm_notifications":
          return processors.dispatchAlarmNotifications(ctx, job.data);
        case "dispatch_system_notification":
          return processors.dispatchSystemNotification(ctx, job.data);
        default:
          throw new Error(`unknown job name: ${job.name}`);
      }
    },
    { connection },
  );
}

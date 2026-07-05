/**
 * The exactly-7 registered BullMQ job names (plan §8 Phase F2 task 4 acceptance: "exactly 4 cron
 * jobs plus the 3 on-demand jobs"). A single string-literal source of truth so the queue/worker/
 * client/tasker modules -- and the tests asserting "exactly 4+3" -- never drift from each other.
 */
export const CRON_JOB_NAMES = [
  "sync_all_connections",
  "evaluate_all_alarms",
  "detect_recurrence",
  "run_data_retention_jobs",
] as const;

export const ON_DEMAND_JOB_NAMES = [
  "sync_connection",
  "dispatch_alarm_notifications",
  "dispatch_system_notification",
] as const;

export type CronJobName = (typeof CRON_JOB_NAMES)[number];
export type OnDemandJobName = (typeof ON_DEMAND_JOB_NAMES)[number];
export type JobName = CronJobName | OnDemandJobName;

/** Single BullMQ queue hosting all 7 job types (distinguished by `job.name`) -- matches the
 *  plan's "single scheduler process" requirement without needing 7 separately-polled queues. */
export const QUEUE_NAME = "manifold";

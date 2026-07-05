/**
 * Env-var config this phase's jobs tier needs, mirroring the relevant subset of `config.py`'s
 * `Settings` fields (defaults copied verbatim). Kept local to `jobs/` rather than a shared
 * app-wide config module -- no such module exists yet in this Node port, and every other module
 * this phase touches (providers/truelayer/auth.ts, notifiers/dispatcher.ts) reads its own env
 * vars at its own composition-root boundary the same way.
 */
export interface JobsConfig {
  redisUrl: string;
  secretKey: string;
  systemNotifierId?: string;
  frontendUrl: string;
  syncCron: string;
  alarmEvalCron: string;
  recurrenceDetectCron: string;
  cleanupCron: string;
  syncRunRetentionDays: number;
  notificationDeliveryRetentionDays: number;
  alarmEvaluationRetentionDays: number;
  eventRetentionDays: number;
}

export function jobsConfigFromEnv(): JobsConfig {
  return {
    redisUrl: process.env.REDIS_URL ?? "redis://manifold-redis:6379/0",
    secretKey: process.env.SECRET_KEY ?? "dev-secret-key",
    systemNotifierId: process.env.SYSTEM_NOTIFIER_ID || undefined,
    frontendUrl: process.env.FRONTEND_URL ?? "http://localhost:3000",
    syncCron: process.env.SYNC_CRON ?? "*/5 * * * *",
    alarmEvalCron: process.env.ALARM_EVAL_CRON ?? "*/5 * * * *",
    recurrenceDetectCron: process.env.RECURRENCE_DETECT_CRON ?? "0 3 * * *",
    cleanupCron: process.env.CLEANUP_CRON ?? "0 4 * * *",
    syncRunRetentionDays: Number(process.env.SYNC_RUN_RETENTION_DAYS ?? 90),
    notificationDeliveryRetentionDays: Number(
      process.env.NOTIFICATION_DELIVERY_RETENTION_DAYS ?? 90,
    ),
    alarmEvaluationRetentionDays: Number(process.env.ALARM_EVALUATION_RETENTION_DAYS ?? 30),
    eventRetentionDays: Number(process.env.EVENT_RETENTION_DAYS ?? 365),
  };
}

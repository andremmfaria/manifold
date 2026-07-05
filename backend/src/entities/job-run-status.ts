import { Entity, PrimaryKey, Property } from "@mikro-orm/decorators/es";

/**
 * `job_run_status` -- Phase I.9 (plan §9 item 9). NET NEW table, no Python/alembic counterpart
 * (verified: Python's TaskIQ-based `@broker.task`s never persisted their own run history --
 * `api/admin.py::list_admin_jobs` only ever reflected static cron config, never last-run state).
 * One row per CRON job name (`jobs/job-names.ts`'s `CRON_JOB_NAMES`, exactly 4) -- the 3 on-demand
 * job types (`ON_DEMAND_JOB_NAMES`) are per-connection/per-alarm/per-notification and have no
 * single "last run" concept the way a whole-instance cron sweep does, so they are deliberately
 * NOT tracked here.
 *
 * Written by `manifold-tasker`'s `Worker` (jobs/worker.ts, after each cron job's processor body
 * settles), read by the API process's `GET /admin/jobs` handler -- same writer-is-worker,
 * reader-is-API split already established by `SyncRun`.
 */
@Entity({ tableName: "job_run_status" })
export class JobRunStatus {
  @PrimaryKey({ type: "string", length: 64 })
  jobName!: string;

  @Property({ type: "datetime" })
  lastRunAt!: Date;

  /** "success" | "failure". Plain string, not a DB-level enum -- matches this codebase's existing
   *  convention for small fixed-value status columns (e.g. `SyncRun.status`). */
  @Property({ type: "string", length: 16 })
  lastStatus!: string;

  @Property({ type: "text", nullable: true })
  lastError?: string | null;
}

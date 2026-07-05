import type { MikroORM } from "@mikro-orm/core";

import { JobRunStatus } from "../entities/job-run-status.js";
import type { CronJobName } from "./job-names.js";

/**
 * Phase I.9 (plan §9 item 9): records the outcome of a cron job run, upserting the single row for
 * that job name. Called from `worker.ts` after each of the 4 cron processors settles (success or
 * throw) -- never from the 3 on-demand job processors, which have no "last run" concept the way a
 * whole-instance sweep does (see `entities/job-run-status.ts`'s doc comment).
 */
export async function recordJobRun(
  orm: MikroORM,
  jobName: CronJobName,
  status: "success" | "failure",
  error?: string,
): Promise<void> {
  const em = orm.em.fork();
  let row = await em.findOne(JobRunStatus, { jobName });
  const now = new Date();
  if (row === null) {
    row = em.create(JobRunStatus, {
      jobName,
      lastRunAt: now,
      lastStatus: status,
      lastError: error ?? null,
    });
  } else {
    row.lastRunAt = now;
    row.lastStatus = status;
    row.lastError = error ?? null;
  }
  await em.flush();
}

/**
 * Phase F1 -- HTTP handler layer for the `admin` resource group (3 operations), a port of
 * `api/admin.py`. All 3 ops are superadmin-gated (matches Python's `Depends(require_superadmin)`
 * on every route in that module).
 *
 * `listAdminJobs` just reflects config cron strings (`config.py` defaults, read from
 * `process.env` here) -- no job-runner dependency needed.
 *
 * `triggerDetectRecurrence`/`triggerEvaluateAlarms` enqueue an on-demand admin "run now" job in
 * Python (`detect_recurrence.kiq()` / `evaluate_all_alarms.kiq()`, TaskIQ).
 *
 * INTEGRATION NOTE (post-cluster-build follow-up): the first pass of this handler defined its own
 * local `AdminJobTrigger` seam with a synthetic-accepted default, because `jobs/client.ts` only
 * declared `dispatchAlarmNotifications` when that pass was written. The concurrent Phase F2.4
 * agent has since landed `JobsClient.triggerDetectRecurrence()`/`triggerEvaluateAllAlarms()` as
 * real, additive methods on that same interface (see `jobs/client.ts`'s own doc comment: "Backs
 * the admin/alarms 'evaluate now' endpoints"). This handler now calls `deps.jobsClient` directly
 * -- the local seam has been removed as superseded, not left as an unused alternate path.
 */
import type { RequestHandler } from "express";

import { requireSuperadmin } from "../middleware/auth.js";
import type { HandlerDeps, HandlerRoute } from "./route-types.js";
import { route } from "./route-types.js";

/** Matches `config.py` defaults exactly. */
const SYNC_CRON = process.env.SYNC_CRON ?? "*/5 * * * *";
const ALARM_EVAL_CRON = process.env.ALARM_EVAL_CRON ?? "*/5 * * * *";
const RECURRENCE_DETECT_CRON = process.env.RECURRENCE_DETECT_CRON ?? "0 3 * * *";
const CLEANUP_CRON = process.env.CLEANUP_CRON ?? "0 4 * * *";

export function createAdminHandlers(deps: HandlerDeps): { routes: HandlerRoute[] } {
  const { jobsClient } = deps;

  const listAdminJobs: RequestHandler = (_req, res) => {
    res.status(200).json({
      jobs: [
        { name: "sync_all_connections", cron: SYNC_CRON },
        { name: "evaluate_all_alarms", cron: ALARM_EVAL_CRON },
        { name: "detect_recurrence", cron: RECURRENCE_DETECT_CRON },
        { name: "run_data_retention_jobs", cron: CLEANUP_CRON },
      ],
    });
  };

  const triggerDetectRecurrence: RequestHandler = (_req, res, next) => {
    void (async () => {
      await jobsClient.triggerDetectRecurrence();
      res.status(202).json({ status: "queued" });
    })().catch(next);
  };

  const triggerEvaluateAlarms: RequestHandler = (_req, res, next) => {
    void (async () => {
      await jobsClient.triggerEvaluateAllAlarms();
      res.status(202).json({ status: "queued" });
    })().catch(next);
  };

  return {
    routes: [
      route("get", "/api/v1/admin/jobs", requireSuperadmin, listAdminJobs),
      route(
        "post",
        "/api/v1/admin/jobs/detect-recurrence/trigger",
        requireSuperadmin,
        triggerDetectRecurrence,
      ),
      route(
        "post",
        "/api/v1/admin/jobs/evaluate-alarms/trigger",
        requireSuperadmin,
        triggerEvaluateAlarms,
      ),
    ],
  };
}

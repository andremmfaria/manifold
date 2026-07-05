/**
 * Phase F1 -- HTTP handler layer for the `admin` resource group, a port of `api/admin.py`
 * (originally 3 operations; Phase I.9 added 2 more trigger endpoints, see below). All ops are
 * superadmin-gated (matches Python's `Depends(require_superadmin)` on every route in that module).
 *
 * `listAdminJobs` reflects config cron strings (`config.py` defaults, read from `process.env`
 * here) merged with each job's last-run state from `JobRunStatus` (Phase I.9, plan §9 item 9 --
 * no Python equivalent, see `entities/job-run-status.ts`).
 *
 * `triggerDetectRecurrence`/`triggerEvaluateAlarms` enqueue an on-demand admin "run now" job in
 * Python (`detect_recurrence.kiq()` / `evaluate_all_alarms.kiq()`, TaskIQ).
 * `triggerSyncAllConnections`/`triggerRunDataRetentionJobs` (Phase I.9) close the gap -- these 2
 * cron jobs had no manual trigger before this item; no Python equivalent existed for either.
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
import { JobRunStatus } from "../entities/job-run-status.js";
import { createInvite, sendInviteEmail } from "../domain/invites.js";
import type { HandlerDeps, HandlerRoute } from "./route-types.js";
import { route } from "./route-types.js";

/** Matches `config.py` defaults exactly. */
const SYNC_CRON = process.env.SYNC_CRON ?? "*/5 * * * *";
const ALARM_EVAL_CRON = process.env.ALARM_EVAL_CRON ?? "*/5 * * * *";
const RECURRENCE_DETECT_CRON = process.env.RECURRENCE_DETECT_CRON ?? "0 3 * * *";
const CLEANUP_CRON = process.env.CLEANUP_CRON ?? "0 4 * * *";

/** Matches `config.py::Settings.frontend_url` equivalent -- same convention as
 *  `handlers/providers.ts::frontendUrlFromEnv` (no shared app-wide config module exists yet in
 *  this port; every phase-owned module reads its own env vars where it needs them). */
function frontendUrlFromEnv(): string {
  return process.env.FRONTEND_URL ?? "http://localhost:3000";
}

export function createAdminHandlers(deps: HandlerDeps): { routes: HandlerRoute[] } {
  const { jobsClient, secretKey } = deps;

  const listAdminJobs: RequestHandler = (req, res, next) => {
    void (async () => {
      const em = req.authEm!;
      const jobNames = [
        { name: "sync_all_connections", cron: SYNC_CRON },
        { name: "evaluate_all_alarms", cron: ALARM_EVAL_CRON },
        { name: "detect_recurrence", cron: RECURRENCE_DETECT_CRON },
        { name: "run_data_retention_jobs", cron: CLEANUP_CRON },
      ];
      const statuses = await em.find(JobRunStatus, {
        jobName: { $in: jobNames.map((j) => j.name) },
      });
      const statusByName = new Map(statuses.map((s) => [s.jobName, s]));
      res.status(200).json({
        jobs: jobNames.map((j) => {
          const status = statusByName.get(j.name);
          return {
            ...j,
            last_run_at: status?.lastRunAt.toISOString(),
            last_status: status?.lastStatus,
            last_error: status?.lastError ?? undefined,
          };
        }),
      });
    })().catch(next);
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

  const triggerSyncAllConnections: RequestHandler = (_req, res, next) => {
    void (async () => {
      await jobsClient.triggerSyncAllConnections();
      res.status(202).json({ status: "queued" });
    })().catch(next);
  };

  const triggerRunDataRetentionJobs: RequestHandler = (_req, res, next) => {
    void (async () => {
      await jobsClient.triggerRunDataRetentionJobs();
      res.status(202).json({ status: "queued" });
    })().catch(next);
  };

  /** Phase I.12 (plan §9 item 12): creates the invited user + invite row, then sends the email
   *  inline (not via BullMQ -- see domain/invites.ts's doc comment on why). If the email send
   *  itself throws, the just-created user + invite rows are deleted (compensating rollback)
   *  before re-throwing as a 500 -- without this, a transient email failure would permanently
   *  block that username/email from ever being (re-)invited, since `createInvite` treats an
   *  existing username as a hard conflict with no "resume a stuck invite" path. */
  const inviteUser: RequestHandler = (req, res, next) => {
    void (async () => {
      const em = req.authEm!;
      const authUser = req.authUser!;
      const body = req.body as { username: string; email: string; is_superadmin?: boolean };
      const { user, invite, rawToken } = await createInvite(
        em,
        { username: body.username, email: body.email, isSuperadmin: body.is_superadmin ?? false },
        authUser.id,
        secretKey,
      );
      try {
        const inviteUrl = `${frontendUrlFromEnv()}/accept-invite?token=${rawToken}`;
        await sendInviteEmail(secretKey, em, {
          toAddress: body.email,
          username: user.username,
          inviteUrl,
        });
      } catch (err) {
        em.remove(invite);
        em.remove(user);
        await em.flush();
        throw err;
      }
      res.status(202).json({ status: "invited" });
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
      route(
        "post",
        "/api/v1/admin/jobs/sync-all-connections/trigger",
        requireSuperadmin,
        triggerSyncAllConnections,
      ),
      route(
        "post",
        "/api/v1/admin/jobs/run-data-retention/trigger",
        requireSuperadmin,
        triggerRunDataRetentionJobs,
      ),
      route("post", "/api/v1/admin/users/invite", requireSuperadmin, inviteUser),
    ],
  };
}

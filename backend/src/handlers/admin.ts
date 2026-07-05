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
import { AuditLogEntry } from "../entities/audit-log.js";
import { createInvite, sendInviteEmail } from "../domain/invites.js";
import { listAuditLog, recordAuditEvent } from "../domain/audit-log.js";
import { adminResetTwoFactor as adminResetTwoFactorDomain } from "../domain/two-factor.js";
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

/** Phase I.6 (plan §9 item 6): same "default/cap, no cursor" shape as `listTransactions`'s own
 *  200-row convention, chosen independently here since an audit feed's natural query pattern
 *  (recent-first, narrowed by filters) doesn't need cursor pagination either. */
const AUDIT_LOG_DEFAULT_LIMIT = 100;
const AUDIT_LOG_MAX_LIMIT = 500;

function serializeAuditLogEntry(entry: AuditLogEntry) {
  return {
    id: entry.id,
    actor_user_id: entry.actorUser?.id ?? undefined,
    actor_username: entry.actorUser?.username ?? undefined,
    action: entry.action,
    target_type: entry.targetType ?? undefined,
    target_id: entry.targetId ?? undefined,
    metadata: entry.metadata ?? undefined,
    ip_address: entry.ipAddress ?? undefined,
    occurred_at: entry.occurredAt.toISOString(),
  };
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
        // No audit row on this path -- the compensating rollback above already removes the
        // user/invite, so there is nothing durable left to correlate an audit entry against.
        em.remove(invite);
        em.remove(user);
        await em.flush();
        throw err;
      }
      recordAuditEvent(em, {
        actorUserId: authUser.id,
        action: "user_invited",
        targetType: "user",
        targetId: user.id,
        metadata: { username: user.username, email: body.email },
      });
      await em.flush();
      res.status(202).json({ status: "invited" });
    })().catch(next);
  };

  /** Phase I.6 (plan §9 item 6): filterable audit-log read. `limit` is clamped to
   *  `[1, AUDIT_LOG_MAX_LIMIT]`, defaulting to `AUDIT_LOG_DEFAULT_LIMIT` -- an out-of-range or
   *  non-numeric query value falls back to the default rather than 422ing (matches
   *  `listTransactions`'s own permissive-query-parsing convention: filters narrow, they don't
   *  hard-fail the request). */
  const listAuditLogHandler: RequestHandler = (req, res, next) => {
    void (async () => {
      const em = req.authEm!;
      const query = req.query as {
        actor_user_id?: string;
        action?: string;
        target_type?: string;
        from?: string;
        to?: string;
        limit?: string;
      };
      const parsedLimit = query.limit !== undefined ? Number(query.limit) : NaN;
      const limit =
        Number.isFinite(parsedLimit) && parsedLimit > 0
          ? Math.min(Math.trunc(parsedLimit), AUDIT_LOG_MAX_LIMIT)
          : AUDIT_LOG_DEFAULT_LIMIT;
      const entries = await listAuditLog(em, {
        actorUserId: query.actor_user_id,
        action: query.action,
        targetType: query.target_type,
        from: query.from !== undefined ? new Date(query.from) : undefined,
        to: query.to !== undefined ? new Date(query.to) : undefined,
        limit,
      });
      res.status(200).json(entries.map(serializeAuditLogEntry));
    })().catch(next);
  };

  /** Phase I.4 (`.plans/redesign/passkeys-2fa-design.md` §3): DEK-free deletes (the superadmin
   *  never reads a TOTP secret or credential), idempotent (a user with no 2FA at all still 204s).
   *  Audit-logged -- resetting someone else's 2nd factor is exactly the security-sensitive admin
   *  action Phase I.6's audit log exists for. */
  const adminResetTwoFactor: RequestHandler = (req, res, next) => {
    void (async () => {
      const em = req.authEm!;
      const authUser = req.authUser!;
      const targetUserId = String(req.params.user_id);
      await adminResetTwoFactorDomain(em, targetUserId);
      recordAuditEvent(em, {
        actorUserId: authUser.id,
        action: "admin_reset_2fa",
        targetType: "user",
        targetId: targetUserId,
      });
      await em.flush();
      res.status(204).end();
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
      route("get", "/api/v1/admin/audit-log", requireSuperadmin, listAuditLogHandler),
      route("delete", "/api/v1/admin/users/:user_id/2fa", requireSuperadmin, adminResetTwoFactor),
    ],
  };
}

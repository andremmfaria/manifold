/**
 * Phase F1 task 1 -- the real app assembly, replacing the Phase A seed's demo `/api/v1/users`
 * in-memory routes (removed; see `index.ts`'s doc comment). Mount order matters and mirrors the
 * plan's own ordering:
 *   1. `express.json()` body parsing.
 *   2. `express-openapi-validator` against the built contract (`api/dist/openapi.json`) --
 *      validates every request/response against the operation the contract defines, and rejects
 *      any method+path it does NOT define with a 404/405 before any handler (ours or the auth
 *      middleware) ever runs, per the plan's "undefined-route" acceptance criterion.
 *   3. Phase F0's auth middleware chain (public-route allowlist, JWT verify, idle-timeout,
 *      must-change-password gate, DEK context) -- owns everything the plan says it owns; this file
 *      never re-implements any of it.
 *   4. Every resource group's routes, mounted from each handler module's exported `routes` array
 *      (`handlers/route-types.ts`'s convention) -- one module per resource group, 23 total.
 *   5. Error handlers, most specific first: this tier's domain errors, then F0's `authErrorHandler`,
 *      then the openapi-validator's own `HttpError` family, then a final catch-all so no thrown
 *      error ever reaches the client as a bare stack trace.
 */
import { createRequire } from "node:module";
import express from "express";
import type { ErrorRequestHandler, Express } from "express";
import * as OpenApiValidator from "express-openapi-validator";
import type { MikroORM } from "@mikro-orm/core";

import { createAuthMiddleware } from "./middleware/auth.js";
import { authErrorHandler } from "./middleware/error-handler.js";
import { NoopJobsClient } from "./jobs/client.js";
import type { JobsClient } from "./jobs/client.js";
import type { HandlerDeps, HandlerRoute } from "./handlers/route-types.js";

import { createAuthHandlers } from "./handlers/auth.js";
import { createHealthHandlers } from "./handlers/health.js";
import { createUsersHandlers } from "./handlers/users.js";
import { createProvidersHandlers } from "./handlers/providers.js";
import { createConnectionsHandlers } from "./handlers/connections.js";
import { createAccountsHandlers } from "./handlers/accounts.js";
import { createIdentitiesHandlers } from "./handlers/identities.js";
import { createAlarmsHandlers } from "./handlers/alarms.js";
import { createTransactionsHandlers } from "./handlers/transactions.js";
import { createCardsHandlers } from "./handlers/cards.js";
import { createDirectDebitsHandlers } from "./handlers/direct-debits.js";
import { createStandingOrdersHandlers } from "./handlers/standing-orders.js";
import { createSyncHandlers } from "./handlers/sync.js";
import { createEventsHandlers } from "./handlers/events.js";
import { createDashboardHandlers } from "./handlers/dashboard.js";
import { createSettingsHandlers } from "./handlers/settings.js";
import { createRecurrenceProfilesHandlers } from "./handlers/recurrence-profiles.js";
import { createNotifiersHandlers } from "./handlers/notifiers.js";
import { createNotificationDeliveriesHandlers } from "./handlers/notification-deliveries.js";
import { createAdminHandlers } from "./handlers/admin.js";
import { createEmailSettingsHandlers } from "./handlers/email-settings.js";
import { createSessionSettingsHandlers } from "./handlers/session-settings.js";
import { createEmailWebhooksHandlers } from "./handlers/email-webhooks.js";
import { createUserPreferencesHandlers } from "./handlers/user-preferences.js";
import { createNotificationPreferencesHandlers } from "./handlers/notification-preferences.js";
import { createInstanceSettingsHandlers } from "./handlers/instance-settings.js";
import { createTwoFactorHandlers } from "./handlers/two-factor.js";

// express-openapi-validator wants either a file path or a parsed document; requiring the JSON
// (via package.json's "exports" -> dist/openapi.json) keeps this file free of any hand-rolled
// path math into the api/ workspace package.
const require = createRequire(import.meta.url);
const apiSpec = require("@manifold/api/openapi.json");

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** Captured by `express.json()`'s `verify` hook below -- the ONLY consumer today is
       *  `handlers/email-webhooks.ts`, which needs the exact bytes (not the re-serialized parsed
       *  object) to check a provider's HMAC/signature header against the raw payload. */
      rawBody?: Buffer;
    }
  }
}

export interface CreateAppOptions {
  orm: MikroORM;
  secretKey: string;
  /** Defaults to `process.env.APP_ENV ?? "production"` -- `config.py::secure_cookies` parity. */
  appEnv?: string;
  /** Defaults to a `NoopJobsClient` -- production wiring (Phase F2.4) injects the real BullMQ
   *  client here; tests inject one that records calls. */
  jobsClient?: JobsClient;
}

/** Every recognized domain-layer error class this tier maps that Phase F0's generic
 *  `isStatusCodedError`-based `authErrorHandler` does NOT already cover (those lack `status`/
 *  `code` fields -- they're plain `Error` subclasses named after their Python-source counterpart,
 *  per `domain/users.ts`). Keyed by `Error.name` rather than `instanceof` so this file does not
 *  need an import-time dependency on every domain module that can throw one of these. */
const DOMAIN_ERROR_STATUS: Record<string, { status: number; code: string }> = {
  ConflictError: { status: 409, code: "conflict" },
  InvalidCredentialsError: { status: 401, code: "invalid_credentials" },
  /** Phase I.12: one shape for unknown/already-used/expired invite tokens (401, same family as
   *  InvalidCredentialsError) -- deliberately indistinguishable so a prober can't tell which. */
  InvalidInviteError: { status: 401, code: "invalid_invite" },
};

const domainErrorHandler: ErrorRequestHandler = (err, _req, res, next) => {
  const mapped = err instanceof Error ? DOMAIN_ERROR_STATUS[err.name] : undefined;
  if (mapped === undefined) {
    next(err);
    return;
  }
  res.status(mapped.status).json({
    detail: {
      error: mapped.code,
      ...(err.message && err.message !== mapped.code ? { message: err.message } : {}),
    },
  });
};

/** Maps `express-openapi-validator`'s own `HttpError` family (`status` + `errors[]`, no `code`
 *  field of its own) onto the contract's `{detail:{error,message?,fields?}}` envelope. */
const openApiValidatorErrorHandler: ErrorRequestHandler = (err, _req, res, next) => {
  const status = (err as { status?: unknown })?.status;
  if (typeof status !== "number") {
    next(err);
    return;
  }
  const code =
    status === 400 || status === 422
      ? "validation_error"
      : status === 401
        ? "unauthorized"
        : status === 403
          ? "forbidden"
          : status === 404
            ? "not_found"
            : status === 405
              ? "method_not_allowed"
              : status === 406
                ? "not_acceptable"
                : status === 413
                  ? "payload_too_large"
                  : status === 415
                    ? "unsupported_media_type"
                    : "internal_error";
  const errors = (err as { errors?: unknown }).errors;
  res.status(status).json({
    detail: {
      error: code,
      message: (err as Error).message,
      ...(Array.isArray(errors)
        ? { fields: errors.map((e: { message?: string }) => e.message ?? String(e)) }
        : {}),
    },
  });
};

const fallbackErrorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  // eslint-disable-next-line no-console
  console.error(err);
  res.status(500).json({ detail: { error: "internal_error" } });
};

export function createApp(options: CreateAppOptions): Express {
  const { orm, secretKey } = options;
  const appEnv = options.appEnv ?? process.env.APP_ENV ?? "production";
  const jobsClient = options.jobsClient ?? new NoopJobsClient();
  const forkEm = () => orm.em.fork();

  const deps: HandlerDeps = { forkEm, secretKey, appEnv, jobsClient };

  const app = express();
  app.use(
    express.json({
      verify: (req, _res, buf) => {
        (req as import("express").Request).rawBody = Buffer.from(buf);
      },
    }),
  );

  app.use(
    OpenApiValidator.middleware({
      apiSpec,
      validateRequests: true,
      validateResponses: true,
    }),
  );

  app.use(createAuthMiddleware({ forkEm, secretKey }));

  const routeModules: { routes: HandlerRoute[] }[] = [
    createHealthHandlers({ forkEm }),
    createAuthHandlers({ forkEm, secretKey, appEnv }),
    createTwoFactorHandlers({ forkEm, secretKey, appEnv }),
    createUsersHandlers(deps),
    createProvidersHandlers(deps),
    createConnectionsHandlers(deps),
    createAccountsHandlers(deps),
    createIdentitiesHandlers(deps),
    createAlarmsHandlers(deps),
    createTransactionsHandlers(deps),
    createCardsHandlers(deps),
    createDirectDebitsHandlers(deps),
    createStandingOrdersHandlers(deps),
    createSyncHandlers(deps),
    createEventsHandlers(deps),
    createDashboardHandlers(deps),
    createSettingsHandlers(deps),
    createRecurrenceProfilesHandlers(deps),
    createNotifiersHandlers(deps),
    createNotificationDeliveriesHandlers(deps),
    createAdminHandlers(deps),
    createEmailSettingsHandlers(deps),
    createSessionSettingsHandlers(deps),
    createEmailWebhooksHandlers(deps),
    createUserPreferencesHandlers(deps),
    createNotificationPreferencesHandlers(deps),
    createInstanceSettingsHandlers(deps),
  ];

  for (const mod of routeModules) {
    for (const r of mod.routes) {
      app[r.method](r.path, ...r.handlers);
    }
  }

  app.use(domainErrorHandler);
  app.use(authErrorHandler);
  app.use(openApiValidatorErrorHandler);
  app.use(fallbackErrorHandler);

  return app;
}

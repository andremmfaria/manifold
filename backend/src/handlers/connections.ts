/**
 * Phase F1 "connections" resource-group handler module -- port of `api/connections.py` (10
 * operations) + `domain/connections.py::delete_connection_cascade` (no Node port of that module
 * exists yet, so the cascade lives here as a private helper -- it is a `connections`-resource
 * concern, not a shared domain service any other handler needs).
 *
 * Ownership-check split (verified against the Python source per operation, not assumed uniform):
 *  - `listConnections`/`getConnection`/`listConnectionSyncRuns`: SCOPE-based (`get_accessible_
 *    scope` + 404-not-403) -- a peer with a read-only `AccountAccess` grant CAN see these.
 *  - `updateConnection`/`deleteConnection`/`getConnectionAuthUrl`/`triggerConnectionSync`: literal
 *    OWNERSHIP-based (`connection.user_id == current_user.id`, plain 403 otherwise) -- Python
 *    never extends these to peers, even a peer who can list/view the connection. `importConnectionJson`
 *    (a new C-11 op with no Python precedent) is grouped with this literal-ownership set since it's
 *    a sync-trigger variant, not a read.
 *  - Because every literal-ownership op's success path has `ownerId === callerId`, this module
 *    reuses `req.authEm` directly for those (already the correct, already-open DEK context) rather
 *    than an extra `withUserDek` wrap -- only the scope-based (peer-readable) ops ever decrypt
 *    under someone else's context, via `queryPerOwner`/`withUserDek(ownerId, ...)`.
 *
 * Provider-tier seam (revised from this task's original brief): the brief assumed `src/providers/`
 * was still a stub being built in parallel and asked for a locally-defined `ProviderService`
 * interface + `NotImplementedProviderService` placeholder. By the time this module was written,
 * the concurrent providers-tier agent had already landed a COMPLETE, working `registry`/`Provider`
 * tier (`providers/registry.ts`, `providers/base.ts`, both provider adapters) -- inventing a fake
 * 501-throwing placeholder on top of working code would be strictly worse, so this module imports
 * `registry`/`registerAllProviders` directly for `auth_kind` gating + `getAuthUrl`, same as Python's
 * `providers.py`/`connections.py` do. The one genuinely-missing seam -- `jobs/client.ts`'s
 * `JobsClient` ALREADY exposes `enqueueSyncConnection` (also more advanced than the brief assumed,
 * which only knew about `dispatchAlarmNotifications`) -- is used directly via `deps.jobsClient`,
 * no extra `SyncTrigger` interface needed. See `importConnectionJson`'s own doc comment for the one
 * remaining real gap (raw-upload ingestion into the JSON provider).
 */
import type { RequestHandler } from "express";
import type { EntityManager } from "@mikro-orm/core";
import { randomBytes } from "node:crypto";
import type {} from "multer";

import { createQueuedSyncRun } from "../domain/sync-engine.js";
import {
  Account,
  AccountIdentity,
  AccountIdentityAssertion,
  ProviderConnection,
} from "../entities/accounts.js";
import { AlarmAccountAssignment } from "../entities/alarms.js";
import { Balance, Card } from "../entities/cards.js";
import { Event } from "../entities/events.js";
import { OAuthState } from "../entities/oauth.js";
import { DirectDebit, RecurrenceProfile, StandingOrder } from "../entities/recurring.js";
import { SyncRun } from "../entities/sync.js";
import { PendingTransaction, Transaction } from "../entities/transactions.js";
import { User } from "../entities/users.js";
import {
  assertInScope,
  getAccessibleScope,
  queryPerOwner,
  resolveOwnerUserId,
} from "../auth/scope.js";
import { withUserDek } from "../auth/dek.js";
import { ForbiddenError, OutOfScopeError } from "../auth/errors.js";
import { registerAllProviders, registry } from "../providers/registry.js";
import type { ProviderConnectionContext } from "../providers/types.js";
import { route, type HandlerDeps, type HandlerRoute } from "./route-types.js";

/** Ad hoc 400s this module's operations raise (`use_oauth_start`/`not_oauth_provider`/
 *  `invalid_provider_type`/`invalid_json`/`file_required`) -- matches the generic `{status,code}`
 *  duck-typed shape `middleware/error-handler.ts::authErrorHandler` already maps, no new
 *  app.ts-level wiring needed. */
class BadRequestError extends Error {
  readonly status = 400;
  readonly code: string;

  constructor(code: string, message?: string) {
    super(message ?? code);
    this.name = "BadRequestError";
    this.code = code;
  }
}

const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

function newOAuthState(): string {
  return randomBytes(24).toString("base64url");
}

function serializeConnection(connection: ProviderConnection) {
  return {
    id: connection.id,
    user_id: connection.user.id,
    provider_type: connection.providerType,
    display_name: connection.displayName ?? undefined,
    status: connection.status,
    auth_status: connection.authStatus,
    config: (connection.config as Record<string, never>) ?? {},
    consent_expires_at: connection.consentExpiresAt?.toISOString() ?? undefined,
    last_sync_at: connection.lastSyncAt?.toISOString() ?? undefined,
    created_at: connection.createdAt.toISOString(),
    updated_at: connection.updatedAt.toISOString(),
  };
}

interface ScopeRow {
  id: string;
  user: { id: string } | string;
}

/** Unencrypted `id`/`user` partial-load, matching `accounts.ts::loadAccountScopeRow`'s
 *  established convention -- never touch an encrypted column before the ownership/scope check. */
async function loadConnectionScopeRow(
  em: EntityManager,
  connectionId: string,
): Promise<{ id: string; ownerId: string } | null> {
  const row = await em.findOne(ProviderConnection, { id: connectionId } as never, {
    fields: ["id", "user"] as never,
  });
  if (row === null) {
    return null;
  }
  const ownerId = resolveOwnerUserId(row as ScopeRow);
  if (ownerId === null) {
    return null;
  }
  return { id: row.id, ownerId };
}

/**
 * Node port of `domain/connections.py::delete_connection_cascade`. Every step here is a raw
 * `nativeDelete`/`nativeUpdate` DML statement -- none of the touched columns are encrypted (the
 * cascade only ever matches/clears plain FK columns), so no DEK context is needed anywhere in
 * this function, matching Python's own cascade (plain SQLAlchemy Core `delete()`/`update()`
 * statements, no ORM entity hydration). Deletion order (deepest grandchildren first) mirrors the
 * Python source's own numbered comment exactly -- see that file for the full rationale of each
 * step; not re-derived here.
 */
async function deleteConnectionCascade(em: EntityManager, connectionId: string): Promise<void> {
  const accountRows = await em.find(Account, { providerConnection: connectionId } as never, {
    fields: ["id"] as never,
  });
  const accountIds = accountRows.map((r) => r.id);

  const cardRows = await em.find(Card, { providerConnection: connectionId } as never, {
    fields: ["id"] as never,
  });
  const cardIds = cardRows.map((r) => r.id);

  if (accountIds.length > 0) {
    await em.nativeDelete(AlarmAccountAssignment, { account: { $in: accountIds } } as never);
    await em.nativeDelete(Balance, { account: { $in: accountIds } } as never);
    await em.nativeDelete(Transaction, { account: { $in: accountIds } } as never);
    await em.nativeDelete(PendingTransaction, { account: { $in: accountIds } } as never);
    await em.nativeDelete(DirectDebit, { account: { $in: accountIds } } as never);
    await em.nativeDelete(StandingOrder, { account: { $in: accountIds } } as never);
    await em.nativeDelete(RecurrenceProfile, { account: { $in: accountIds } } as never);
    await em.nativeDelete(Event, { account: { $in: accountIds } } as never);
    await em.nativeDelete(SyncRun, { account: { $in: accountIds } } as never);
    await em.nativeDelete(AccountIdentityAssertion, {
      $or: [{ accountA: { $in: accountIds } }, { accountB: { $in: accountIds } }],
    } as never);
    await em.nativeUpdate(
      AccountIdentity,
      { masterAccount: { $in: accountIds } } as never,
      { masterAccount: null } as never,
    );
  }

  if (cardIds.length > 0) {
    await em.nativeDelete(Balance, { card: { $in: cardIds } } as never);
  }

  await em.nativeDelete(Card, { providerConnection: connectionId } as never);
  await em.nativeDelete(Account, { providerConnection: connectionId } as never);
  await em.nativeDelete(SyncRun, { providerConnection: connectionId } as never);
  await em.nativeDelete(OAuthState, { connection: connectionId } as never);
  await em.nativeDelete(ProviderConnection, { id: connectionId } as never);
}

export function createConnectionsHandlers(deps: HandlerDeps): { routes: HandlerRoute[] } {
  const { secretKey, jobsClient } = deps;

  const listConnections: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      const em: EntityManager = req.authEm!;
      const scope = await getAccessibleScope(em, user.id, "connections", "R");

      const rows = await em.find(ProviderConnection, { user: { $in: [...scope] } } as never, {
        fields: ["id", "user"] as never,
      });
      const idsByOwner = new Map<string, string[]>();
      for (const row of rows) {
        const ownerId = resolveOwnerUserId(row as ScopeRow)!;
        const bucket = idsByOwner.get(ownerId);
        if (bucket) {
          bucket.push(row.id);
        } else {
          idsByOwner.set(ownerId, [row.id]);
        }
      }

      const items: ReturnType<typeof serializeConnection>[] = [];
      await queryPerOwner(em, idsByOwner.keys(), secretKey, async (ownerEm, ownerId) => {
        const ids = idsByOwner.get(ownerId)!;
        const conns = await ownerEm.find(ProviderConnection, { id: { $in: ids } } as never);
        items.push(...conns.map(serializeConnection));
        return [];
      });
      res.status(200).json(items);
    })().catch(next);
  };

  const createConnection: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      const em: EntityManager = req.authEm!;
      const body = req.body as {
        provider_type: string;
        display_name?: string;
        credentials?: Record<string, unknown>;
        config?: Record<string, unknown>;
      };
      registerAllProviders();
      const provider = registry.get(body.provider_type);
      if (provider.authKind === "oauth") {
        throw new BadRequestError("use_oauth_start", "Use POST /connections/oauth/start");
      }

      const connection = em.create(ProviderConnection, {
        user: em.getReference(User, user.id),
        providerType: body.provider_type,
        displayName: body.display_name ?? null,
        status: "inactive",
        authStatus: "connected",
        credentialsEncrypted: body.credentials ?? {},
        config: body.config ?? {},
      } as never);
      await em.flush();
      res.status(201).json(serializeConnection(connection));
    })().catch(next);
  };

  const oauthStart: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      const em: EntityManager = req.authEm!;
      const body = req.body as { provider_type: string; display_name?: string };
      registerAllProviders();
      const provider = registry.get(body.provider_type);
      if (provider.authKind !== "oauth") {
        throw new BadRequestError("not_oauth_provider");
      }

      const state = newOAuthState();
      em.create(OAuthState, {
        state,
        providerType: body.provider_type,
        connection: null,
        user: em.getReference(User, user.id),
        displayName: body.display_name ?? null,
        expiresAt: new Date(Date.now() + OAUTH_STATE_TTL_MS),
      } as never);
      await em.flush();

      const context: ProviderConnectionContext = {
        id: "",
        userId: user.id,
        providerType: body.provider_type,
        credentials: {},
        config: { oauth_state: state },
      };
      const authUrl = await provider.getAuthUrl(context);
      res.status(200).json({ auth_url: authUrl });
    })().catch(next);
  };

  const getConnection: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      const em: EntityManager = req.authEm!;
      const connectionId = String(req.params.connection_id);

      const scopeRow = await loadConnectionScopeRow(em, connectionId);
      if (scopeRow === null) {
        throw new OutOfScopeError();
      }
      const scope = await getAccessibleScope(em, user.id, "connections", "R");
      assertInScope(scope, scopeRow.ownerId);

      const connection = await withUserDek(em, scopeRow.ownerId, secretKey, (ownerEm) =>
        ownerEm.findOne(ProviderConnection, { id: connectionId } as never),
      );
      if (connection === null) {
        throw new OutOfScopeError();
      }
      res.status(200).json(serializeConnection(connection));
    })().catch(next);
  };

  const updateConnection: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      const em: EntityManager = req.authEm!;
      const connectionId = String(req.params.connection_id);
      const body = req.body as {
        display_name?: string;
        status?: string;
        auth_status?: string;
        credentials?: Record<string, unknown>;
        config?: Record<string, unknown>;
      };

      const scopeRow = await loadConnectionScopeRow(em, connectionId);
      if (scopeRow === null) {
        throw new OutOfScopeError();
      }
      if (scopeRow.ownerId !== user.id) {
        throw new ForbiddenError("forbidden");
      }

      const connection = await em.findOne(ProviderConnection, { id: connectionId } as never);
      if (connection === null) {
        throw new OutOfScopeError();
      }
      if (body.display_name !== undefined) {
        connection.displayName = body.display_name;
      }
      if (body.status !== undefined) {
        connection.status = body.status;
      }
      if (body.auth_status !== undefined) {
        connection.authStatus = body.auth_status;
      }
      if (body.credentials !== undefined) {
        connection.credentialsEncrypted = body.credentials;
      }
      if (body.config !== undefined) {
        connection.config = body.config;
      }
      await em.flush();
      res.status(200).json(serializeConnection(connection));
    })().catch(next);
  };

  const deleteConnection: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      const em: EntityManager = req.authEm!;
      const connectionId = String(req.params.connection_id);

      const scopeRow = await loadConnectionScopeRow(em, connectionId);
      if (scopeRow === null) {
        throw new OutOfScopeError();
      }
      if (scopeRow.ownerId !== user.id) {
        throw new ForbiddenError("forbidden");
      }

      // Matches `delete_connection_cascade`'s own contract ("operates entirely within the
      // caller's transaction -- does NOT commit"): the whole cascade + final row delete run
      // atomically, so a mid-cascade crash rolls back cleanly instead of leaving orphans.
      await em.transactional(async (trx) => {
        await deleteConnectionCascade(trx, connectionId);
      });
      res.status(204).end();
    })().catch(next);
  };

  const getConnectionAuthUrl: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      const em: EntityManager = req.authEm!;
      const connectionId = String(req.params.connection_id);

      const scopeRow = await loadConnectionScopeRow(em, connectionId);
      if (scopeRow === null) {
        throw new OutOfScopeError();
      }
      if (scopeRow.ownerId !== user.id) {
        throw new ForbiddenError("forbidden");
      }
      registerAllProviders();
      const connection = await em.findOne(ProviderConnection, { id: connectionId } as never);
      if (connection === null) {
        throw new OutOfScopeError();
      }
      const provider = registry.get(connection.providerType);
      const state = newOAuthState();
      em.create(OAuthState, {
        state,
        providerType: connection.providerType,
        connection: em.getReference(ProviderConnection, connection.id),
        user: em.getReference(User, connection.user.id),
        displayName: connection.displayName ?? null,
        expiresAt: new Date(Date.now() + OAUTH_STATE_TTL_MS),
      } as never);
      const config = {
        ...((connection.config as Record<string, unknown>) ?? {}),
        oauth_state: state,
      };
      connection.config = config;
      await em.flush();

      const context: ProviderConnectionContext = {
        id: connection.id,
        userId: connection.user.id,
        providerType: connection.providerType,
        credentials: (connection.credentialsEncrypted as Record<string, unknown>) ?? {},
        config,
      };
      const authUrl = await provider.getAuthUrl(context);
      res.status(200).json({ auth_url: authUrl });
    })().catch(next);
  };

  const triggerConnectionSync: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      const em: EntityManager = req.authEm!;
      const connectionId = String(req.params.connection_id);

      const scopeRow = await loadConnectionScopeRow(em, connectionId);
      if (scopeRow === null) {
        throw new OutOfScopeError();
      }
      if (scopeRow.ownerId !== user.id) {
        throw new ForbiddenError("forbidden");
      }

      const run = createQueuedSyncRun(em, em.getReference(ProviderConnection, connectionId));
      await em.flush();
      // NOTE (Phase F2.4 gap, flagged not silently dropped): Python's `trigger_connection_sync`
      // falls back to running the sync INLINE when the broker enqueue throws (C-3, `sync-trigger
      // inline fallback`) -- that fallback belongs to the jobs tier (`BullMqJobsClient`/the not-
      // yet-built Node `SyncEngine` orchestration loop), not this HTTP handler, since there is no
      // synchronous in-process sync-execution path in this port yet. This handler always enqueues
      // and always returns 202 with the queued run; the inline-fallback acceptance criterion is
      // Phase F2.4's to satisfy, inside `jobs/client.ts`'s real implementation.
      await jobsClient.enqueueSyncConnection({ connectionId, syncRunId: run.id });
      res.status(202).json({ sync_run_id: run.id, status: run.status });
    })().catch(next);
  };

  const importConnectionJson: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      const em: EntityManager = req.authEm!;
      const connectionId = String(req.params.connection_id);

      const scopeRow = await loadConnectionScopeRow(em, connectionId);
      if (scopeRow === null) {
        throw new OutOfScopeError();
      }
      if (scopeRow.ownerId !== user.id) {
        throw new ForbiddenError("forbidden");
      }

      const connection = await em.findOne(ProviderConnection, { id: connectionId } as never);
      if (connection === null) {
        throw new OutOfScopeError();
      }
      if (connection.providerType !== "json") {
        throw new BadRequestError(
          "invalid_provider_type",
          "json-import is only valid for connections whose provider_type is the JSON provider",
        );
      }

      // `express-openapi-validator` already ran its own bundled `multer.any()` for this multipart
      // route (confirmed empirically, not assumed -- see this handler's file-level doc comment):
      // the operation's requestBody declares a `multipart/form-data` content type, and EOV's
      // `openapi.multipart.js::shouldHandle` engages unconditionally for ANY declared multipart
      // operation matching the request's actual content-type, regardless of the (missing, see
      // `api-types.d.ts`'s "KNOWN TOOLING LIMITATION" comment on this operation) `format: binary`
      // annotation. `req.files` is therefore already populated by the time this handler runs --
      // adding a second multer instance here would try to re-read the already-consumed request
      // stream and fail/hang. Do not add one.
      const files = (req.files as Express.Multer.File[] | undefined) ?? [];
      const uploaded = files.find((f) => f.fieldname === "file");
      if (uploaded === undefined) {
        throw new BadRequestError("file_required", "multipart file field 'file' is required");
      }

      let payload: unknown;
      try {
        payload = JSON.parse(uploaded.buffer.toString("utf8"));
      } catch {
        throw new BadRequestError("invalid_json", "uploaded file is not valid JSON");
      }
      if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
        throw new BadRequestError("invalid_json", "uploaded JSON must be an object");
      }

      // TODO(Phase F2.4/G, C-11 real wiring): `providers/json-provider/adapter.ts::JsonProvider`
      // only reads its payload from `context.config.url`/`context.config.path` today -- it has no
      // raw-payload/inline-bytes ingestion path (that file is owned by the concurrent providers-
      // tier agent, out of this module's edit scope). Stashing the parsed upload under
      // `config.uploaded_payload` is forward-compatible groundwork: once the JSON provider adapter
      // gains an inline-payload branch, the enqueued sync below will find it here. Until then, a
      // real worker-side sync of a connection created this way will still fail with "JSON provider
      // source missing" -- this endpoint honestly reflects that by validating + queuing, not by
      // claiming to have fully wired the ingestion path.
      const config = {
        ...((connection.config as Record<string, unknown>) ?? {}),
        uploaded_payload: payload,
      };
      connection.config = config;
      await em.flush();

      const run = createQueuedSyncRun(em, em.getReference(ProviderConnection, connectionId));
      await em.flush();
      await jobsClient.enqueueSyncConnection({ connectionId, syncRunId: run.id });
      res.status(202).json({ sync_run_id: run.id, status: run.status });
    })().catch(next);
  };

  const listConnectionSyncRuns: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      const em: EntityManager = req.authEm!;
      const connectionId = String(req.params.connection_id);

      const scopeRow = await loadConnectionScopeRow(em, connectionId);
      if (scopeRow === null) {
        throw new OutOfScopeError();
      }
      const scope = await getAccessibleScope(em, user.id, "connections", "R");
      assertInScope(scope, scopeRow.ownerId);

      const limit = req.query.limit !== undefined ? Number(req.query.limit) : undefined;
      const runs = await em.find(SyncRun, { providerConnection: connectionId } as never, {
        orderBy: { createdAt: "desc" },
        ...(limit !== undefined ? { limit } : {}),
      });
      res.status(200).json({
        items: runs.map((run) => ({
          id: run.id,
          provider_connection_id: run.providerConnection.id,
          account_id: run.account?.id ?? undefined,
          status: run.status,
          started_at: run.startedAt?.toISOString() ?? undefined,
          completed_at: run.completedAt?.toISOString() ?? undefined,
          accounts_synced: run.accountsSynced ?? undefined,
          transactions_synced: run.transactionsSynced ?? undefined,
          new_transactions: run.newTransactions ?? undefined,
          error_code: run.errorCode ?? undefined,
          error_detail: (run.errorDetail as Record<string, never>) ?? undefined,
          created_at: run.createdAt.toISOString(),
        })),
      });
    })().catch(next);
  };

  return {
    routes: [
      route("get", "/api/v1/connections", listConnections),
      route("post", "/api/v1/connections", createConnection),
      route("post", "/api/v1/connections/oauth/start", oauthStart),
      route("get", "/api/v1/connections/:connection_id", getConnection),
      route("patch", "/api/v1/connections/:connection_id", updateConnection),
      route("delete", "/api/v1/connections/:connection_id", deleteConnection),
      route("get", "/api/v1/connections/:connection_id/auth-url", getConnectionAuthUrl),
      route("post", "/api/v1/connections/:connection_id/json-import", importConnectionJson),
      route("post", "/api/v1/connections/:connection_id/sync", triggerConnectionSync),
      route("get", "/api/v1/connections/:connection_id/sync-runs", listConnectionSyncRuns),
    ],
  };
}

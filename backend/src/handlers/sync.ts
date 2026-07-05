/**
 * Phase F1 "sync" resource-group handler module -- port of `api/sync.py` (2 operations:
 * top-level `GET /sync-runs` list + `GET /sync-runs/{id}`). NOTE: `listConnectionSyncRuns` (the
 * per-connection nested listing, `GET /connections/{id}/sync-runs`) belongs to `handlers/
 * connections.ts`, not here -- this module only owns the two scope-fanned-out top-level ops.
 *
 * `SyncRun` has NO encrypted columns at all (`entities/sync.ts`'s doc comment: `errorDetail` is
 * plain native JSON, unlike most other free-form JSON columns in this schema; every other column
 * is a plain scalar) -- neither does the `ProviderConnection.user`/`id` FK/PK this module joins
 * through for the scope filter. So, unlike `accounts.ts`/`events.ts`, this module never needs a
 * per-owner DEK context or `queryPerOwner`: the scope filter is a single ordinary (unencrypted)
 * query across the caller's entire accessible scope, exactly mirroring Python's own single-SQL-
 * query approach (`sync.py::list_sync_runs`/`get_sync_run`, both join `ProviderConnection` and
 * filter `user_id.in_(scope)` in one query, no per-row DEK dance).
 */
import type { RequestHandler } from "express";

import { SyncRun } from "../entities/sync.js";
import { getAccessibleScope } from "../auth/scope.js";
import { OutOfScopeError } from "../auth/errors.js";
import { route, type HandlerDeps, type HandlerRoute } from "./route-types.js";

function serializeSyncRun(run: SyncRun) {
  return {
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
  };
}

export function createSyncHandlers(_deps: HandlerDeps): { routes: HandlerRoute[] } {
  const listSyncRuns: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      const em = req.authEm!;
      const scope = [...(await getAccessibleScope(em, user.id, "connections", "R"))];

      const runs = await em.find(
        SyncRun,
        { providerConnection: { user: { $in: scope } } } as never,
        { orderBy: { createdAt: "desc" } },
      );
      res.status(200).json(runs.map(serializeSyncRun));
    })().catch(next);
  };

  const getSyncRun: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      const em = req.authEm!;
      const scope = [...(await getAccessibleScope(em, user.id, "connections", "R"))];
      const syncRunId = String(req.params.sync_run_id);

      const run = await em.findOne(SyncRun, {
        id: syncRunId,
        providerConnection: { user: { $in: scope } },
      } as never);
      if (run === null) {
        throw new OutOfScopeError();
      }
      res.status(200).json(serializeSyncRun(run));
    })().catch(next);
  };

  return {
    routes: [
      route("get", "/api/v1/sync-runs", listSyncRuns),
      route("get", "/api/v1/sync-runs/:sync_run_id", getSyncRun),
    ],
  };
}

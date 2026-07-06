import type { FastifyInstance } from "fastify";
import { resolveScope } from "../../authz/grant-scope-resolver.js";
import { resolveUserDek } from "../actor-dek.js";
import { listAccountsByUser, getAccountById } from "../../repositories/accounts.repo.js";
import { getBalanceSnapshotsByAccount } from "../../repositories/balance-snapshots.repo.js";
import { requireAuth } from "../middleware.js";

/**
 * `/accounts/{id}` PATCH (rename/hide) is Milestone 6 scope
 * (system-design.md §5) — only the read routes ship here.
 */
export function registerAccountsRoutes(app: FastifyInstance): void {
  app.get("/accounts", { preHandler: requireAuth }, async (request) => {
    const scope = resolveScope(request.actor!, "accounts", "read");
    const all = await Promise.all(
      scope.ownerIds.map((ownerId) => listAccountsByUser(request.server.db, ownerId)),
    );
    return all.flat();
  });

  app.get<{ Params: { id: string } }>(
    "/accounts/:id",
    { preHandler: requireAuth },
    async (request, reply) => {
      const scope = resolveScope(request.actor!, "accounts", "read");
      const acct = await getAccountById(request.server.db, request.params.id);
      if (!acct || !scope.ownerIds.includes(acct.user_id)) {
        return reply.code(404).send({ error: "not_found", message: "Account not found." });
      }
      return acct;
    },
  );

  app.get<{ Params: { id: string } }>(
    "/accounts/:id/balances",
    { preHandler: requireAuth },
    async (request, reply) => {
      const scope = resolveScope(request.actor!, "accounts", "read");
      const acct = await getAccountById(request.server.db, request.params.id);
      if (!acct || !scope.ownerIds.includes(acct.user_id)) {
        return reply.code(404).send({ error: "not_found", message: "Account not found." });
      }
      const dek = await resolveUserDek(request.server.db, request.server.keyProvider, acct.user_id);
      return getBalanceSnapshotsByAccount(request.server.db, dek, acct.id);
    },
  );
}

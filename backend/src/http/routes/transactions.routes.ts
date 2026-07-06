import type { FastifyInstance } from "fastify";
import { resolveScope } from "../../authz/grant-scope-resolver.js";
import { resolveUserDek } from "../actor-dek.js";
import { listAccountsByUser, getAccountById } from "../../repositories/accounts.repo.js";
import {
  listTransactionsScoped,
  getTransactionById,
  getTransactionAccountId,
} from "../../repositories/transactions.repo.js";
import { requireAuth } from "../middleware.js";

interface TransactionsQuery {
  account_id?: string;
  currency?: string;
  status?: "PENDING" | "SETTLED";
  date_from?: string;
  date_to?: string;
  q?: string;
}

export function registerTransactionsRoutes(app: FastifyInstance): void {
  app.get<{ Querystring: TransactionsQuery }>(
    "/transactions",
    { preHandler: requireAuth },
    async (request, reply) => {
      const scope = resolveScope(request.actor!, "transactions", "read");
      const dek = await resolveUserDek(
        request.server.db,
        request.server.keyProvider,
        request.actor!.id,
      );

      const ownedAccounts = (
        await Promise.all(scope.ownerIds.map((id) => listAccountsByUser(request.server.db, id)))
      ).flat();
      let accountIds = ownedAccounts.map((a) => a.id);

      const { account_id, currency, status, date_from, date_to, q } = request.query;
      if (account_id) {
        if (!accountIds.includes(account_id)) {
          return reply.code(403).send({ error: "forbidden", message: "Account not accessible." });
        }
        accountIds = [account_id];
      }

      return listTransactionsScoped(request.server.db, dek, {
        accountIds,
        currency,
        status,
        dateFrom: date_from,
        dateTo: date_to,
        q,
      });
    },
  );

  app.get<{ Params: { id: string } }>(
    "/transactions/:id",
    { preHandler: requireAuth },
    async (request, reply) => {
      const scope = resolveScope(request.actor!, "transactions", "read");

      // Ownership check *before* decrypting (see connections.routes.ts for
      // why: decrypting with the wrong owner's DEK throws, not 404s).
      const accountId = await getTransactionAccountId(request.server.db, request.params.id);
      const acct = accountId ? await getAccountById(request.server.db, accountId) : undefined;
      if (!acct || !scope.ownerIds.includes(acct.user_id)) {
        return reply.code(404).send({ error: "not_found", message: "Transaction not found." });
      }

      const dek = await resolveUserDek(request.server.db, request.server.keyProvider, acct.user_id);
      const tx = await getTransactionById(request.server.db, dek, request.params.id);
      return tx;
    },
  );
}

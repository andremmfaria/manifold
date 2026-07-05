/**
 * Phase F1 "identities" resource-group handler module -- port of `api/identities.py` (5
 * operations). Pure HTTP plumbing per the plan's explicit instruction: every merge/unmerge/
 * suggestion RULE lives in the already-built `domain/account-identity.ts` (Phase E); this module
 * only parses the request, resolves/asserts scope, opens the right DEK context, calls the domain
 * function, and serializes the result.
 *
 * DEK-context notes (mirrors Python's `with_user_dek` call sites exactly):
 *  - `AccountIdentity`'s own columns (`user`/`origin`/`masterAccount`/`mergedInto`/`mergedAt`) are
 *    ALL plain scalars/FKs (`entities/accounts.ts`) -- loading/scope-checking an identity itself
 *    never needs a DEK context.
 *  - `Account.displayName` (surfaced in `IdentityMember`/merge-suggestion scoring) IS encrypted
 *    (`EncryptedTextType`) -- `getIdentity`/`getIdentitySuggestions` open the relevant owner's DEK
 *    context before touching member accounts, same as Python's `_get()` closures.
 *  - `mergeAccounts`/`unmergeAccount` read/write `Account`/`AccountIdentifier` encrypted columns
 *    internally, so both run inside `withUserDek(ownerId, ...)`, matching `_do_merge`/
 *    `_do_unmerge` in Python.
 *  - `writeAssertion` (backing `dismissSuggestion`) only touches `AccountIdentityAssertion`
 *    (`kind`/`accountA`/`accountB`, all plain FKs/text) -- Python's own `dismiss_suggestion` calls
 *    `_write_assertion` with NO `with_user_dek` wrapper either, so this port doesn't add one.
 */
import type { RequestHandler } from "express";
import type { EntityManager } from "@mikro-orm/core";

import {
  IDENTITY_AGGREGATION_ENABLED,
  mergeAccounts,
  suggestMerges,
  unmergeAccount,
  writeAssertion,
} from "../domain/account-identity.js";
import { Account, AccountIdentity } from "../entities/accounts.js";
import { assertInScope, getAccessibleScope, resolveOwnerUserId } from "../auth/scope.js";
import { withUserDek } from "../auth/dek.js";
import { OutOfScopeError } from "../auth/errors.js";
import { route, type HandlerDeps, type HandlerRoute } from "./route-types.js";

interface ScopeRow {
  id: string;
  user: { id: string } | string;
}

/** Raw (unencrypted-only) account lookup + scope assertion, mirroring `accounts.ts::
 *  loadAccountScopeRow`/`requireAccountInScope` -- reused by every op here that starts from an
 *  `account_id`. Throws `OutOfScopeError` (404) for both "doesn't exist" and "not in my scope". */
async function requireAccountOwner(
  em: EntityManager,
  scope: Set<string>,
  accountId: string,
): Promise<string> {
  const row = await em.findOne(Account, { id: accountId } as never, {
    fields: ["id", "user"] as never,
  });
  const ownerId = row === null ? null : resolveOwnerUserId(row as ScopeRow);
  if (row === null || ownerId === null || !scope.has(ownerId)) {
    throw new OutOfScopeError();
  }
  return ownerId;
}

function serializeMember(acct: Account) {
  return {
    id: acct.id,
    user_id: acct.user.id,
    provider_account_id: acct.providerAccountId,
    account_type: acct.accountType,
    currency: acct.currency,
    display_name: acct.displayName ?? undefined,
    identity_id: acct.identity?.id ?? undefined,
    created_at: acct.createdAt.toISOString(),
  };
}

export function createIdentitiesHandlers(deps: HandlerDeps): { routes: HandlerRoute[] } {
  const { secretKey, jobsClient } = deps;

  const mergeIdentities: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      const em: EntityManager = req.authEm!;
      const body = req.body as { account_ids: string[] };
      const scope = await getAccessibleScope(em, user.id, "identities", "RW");

      let ownerUserId: string | null = null;
      for (const aid of body.account_ids) {
        const row = await em.findOne(Account, { id: aid } as never, {
          fields: ["id", "user"] as never,
        });
        const rowOwner = row === null ? null : resolveOwnerUserId(row as ScopeRow);
        if (row === null || rowOwner === null || !scope.has(rowOwner)) {
          throw new OutOfScopeError();
        }
        if (ownerUserId === null) {
          ownerUserId = rowOwner;
        } else if (ownerUserId !== rowOwner) {
          const err = new Error("accounts_must_share_owner") as Error & {
            status: number;
            code: string;
          };
          err.status = 422;
          err.code = "accounts_must_share_owner";
          throw err;
        }
      }
      if (ownerUserId === null) {
        throw new OutOfScopeError();
      }

      const survivorId = await withUserDek(em, ownerUserId, secretKey, (ownerEm) =>
        mergeAccounts(ownerEm, ownerUserId!, body.account_ids),
      );

      // Post-commit, best-effort: enqueue a sync for each distinct connection under the survivor
      // identity (Move A, `identities.py::merge_identities` parity) -- failure here must never
      // affect the 200 response, so every enqueue error is caught and swallowed, not surfaced.
      const memberRows = await em.find(Account, { identity: survivorId } as never, {
        fields: ["id", "providerConnection"] as never,
      });
      const connectionIds = new Set(
        memberRows.map((r) => r.providerConnection.id).filter((id): id is string => id != null),
      );
      for (const cid of connectionIds) {
        try {
          await jobsClient.enqueueSyncConnection({ connectionId: cid });
        } catch {
          // Non-fatal: matches Python's `except Exception: logger.warning(...)` swallow.
        }
      }

      res.status(200).json({ identity_id: survivorId, account_ids: body.account_ids });
    })().catch(next);
  };

  const unmergeIdentity: RequestHandler = (req, res, next) => {
    void (async () => {
      const em: EntityManager = req.authEm!;
      const user = req.authUser!;
      const body = req.body as { account_id: string };
      const scope = await getAccessibleScope(em, user.id, "identities", "RW");
      const ownerUserId = await requireAccountOwner(em, scope, body.account_id);

      const caveat = await withUserDek(em, ownerUserId, secretKey, (ownerEm) =>
        unmergeAccount(ownerEm, ownerUserId, body.account_id, secretKey),
      );
      res.status(200).json({ caveat });
    })().catch(next);
  };

  const getIdentitySuggestions: RequestHandler = (req, res, next) => {
    void (async () => {
      const em: EntityManager = req.authEm!;
      const user = req.authUser!;

      // Suggestions are personal (not scope-expanded) -- only the caller's own accounts, matching
      // Python's `get_suggestions` (no `get_accessible_scope` call at all).
      const raw = await withUserDek(em, user.id, secretKey, (ownerEm) =>
        suggestMerges(ownerEm, user.id),
      );
      res.status(200).json({
        suggestions: raw.map((s) => ({
          account_a_id: s.accountAId,
          account_b_id: s.accountBId,
          score: s.score,
          reasons: s.reasons,
        })),
        aggregated: IDENTITY_AGGREGATION_ENABLED,
      });
    })().catch(next);
  };

  const dismissSuggestion: RequestHandler = (req, res, next) => {
    void (async () => {
      const em: EntityManager = req.authEm!;
      const user = req.authUser!;
      const body = req.body as {
        account_a_id: string;
        account_b_id: string;
        write_do_not_merge?: boolean;
      };
      const scope = await getAccessibleScope(em, user.id, "identities", "RW");
      const ownerA = await requireAccountOwner(em, scope, body.account_a_id);
      await requireAccountOwner(em, scope, body.account_b_id);

      const writeDoNotMerge = body.write_do_not_merge ?? true;
      if (writeDoNotMerge) {
        await writeAssertion(em, ownerA, "do_not_merge", body.account_a_id, body.account_b_id);
      }
      res.status(200).json({ dismissed: true });
    })().catch(next);
  };

  const getIdentity: RequestHandler = (req, res, next) => {
    void (async () => {
      const em: EntityManager = req.authEm!;
      const user = req.authUser!;
      const identityId = String(req.params.identity_id);

      const identity = await em.findOne(AccountIdentity, { id: identityId } as never);
      if (identity === null) {
        throw new OutOfScopeError();
      }
      const scope = await getAccessibleScope(em, user.id, "identities", "R");
      assertInScope(scope, identity.user.id);

      const result = await withUserDek(em, identity.user.id, secretKey, async (ownerEm) => {
        const members = await ownerEm.find(Account, { identity: identityId } as never);
        return {
          id: identity.id,
          user_id: identity.user.id,
          origin: identity.origin as "auto" | "manual",
          master_account_id: identity.masterAccount?.id ?? undefined,
          merged_into: identity.mergedInto?.id ?? undefined,
          merged_at: identity.mergedAt?.toISOString() ?? undefined,
          created_at: identity.createdAt.toISOString(),
          updated_at: identity.updatedAt.toISOString(),
          members: members.map(serializeMember),
          aggregated: IDENTITY_AGGREGATION_ENABLED,
        };
      });
      res.status(200).json(result);
    })().catch(next);
  };

  return {
    routes: [
      route("post", "/api/v1/identities/merge", mergeIdentities),
      route("get", "/api/v1/identities/suggestions", getIdentitySuggestions),
      route("post", "/api/v1/identities/suggestions/dismiss", dismissSuggestion),
      route("post", "/api/v1/identities/unmerge", unmergeIdentity),
      route("get", "/api/v1/identities/:identity_id", getIdentity),
    ],
  };
}

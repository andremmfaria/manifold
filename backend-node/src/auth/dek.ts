/**
 * Node port of `api/_crypto.py`'s DEK-context helpers (`get_user_dek`, `with_user_dek`,
 * `with_master_dek`), reusing Phase C's `AsyncLocalStorage`-based `dek-context.ts` primitive.
 * Plan §8 Phase F0 task 4/6: this is THE place `withUserDek`/`withMasterDek` live -- HTTP
 * middleware (`middleware/auth.ts`), BullMQ workers (Phase F2.4), and the `backfill-identities`
 * CLI (Phase F2.5, see `domain/identity-backfill.ts`'s own doc comment) all consume these two
 * functions rather than re-deriving DEKs or opening `AsyncLocalStorage` contexts themselves.
 *
 * Deliberate divergence from Python's `with_user_dek(session, user_id, fn)`: Python passes the
 * caller's own `AsyncSession` straight through, because SQLAlchemy's identity map does not suffer
 * the cross-owner corruption this port's `EncryptedBlobType.compareValues` doc (`encrypted-
 * types.ts`) and `test/schema/dek-context.test.ts`'s F6 test empirically found in MikroORM: a
 * *shared* `EntityManager` whose identity map has already seen owner A's decrypted entities will,
 * on a later `flush()` under owner B's DEK context, treat A's rows as dirty (nonce drift) and
 * silently re-encrypt them under B's key. The only correct pattern is a fresh fork per owner
 * boundary -- so `withUserDek` forks internally on every call, making "one fork per owner" a
 * property of the helper itself rather than a discipline every call site has to remember (exactly
 * the gap Phase F0 exists to close; see plan's F6 acceptance criterion).
 */
import type { EntityManager } from "@mikro-orm/core";

import { withDekContext } from "../crypto/dek-context.js";
import { decryptBytes, dekMasterKey } from "../crypto/encryption.js";
import { User } from "../entities/users.js";

/** Matches Python's `RuntimeError("owner missing")` in `api/_crypto.py::get_user_dek`. */
export class OwnerMissingError extends Error {
  constructor(userId: string) {
    super(`owner missing: ${userId}`);
    this.name = "OwnerMissingError";
  }
}

/** Decrypts `userId`'s `encrypted_dek` under the derived master key. Fails closed: throws
 *  `OwnerMissingError` if the user row doesn't exist, and propagates any AES-GCM auth-tag failure
 *  (wrong/corrupt ciphertext) rather than returning a garbage key. */
export async function getUserDek(
  em: EntityManager,
  userId: string,
  secretKey: string,
): Promise<Buffer> {
  const user = await em.findOne(User, { id: userId });
  if (user === null) {
    throw new OwnerMissingError(userId);
  }
  return decryptBytes(user.encryptedDek, dekMasterKey(secretKey));
}

/**
 * Forks `rootEm`, decrypts `userId`'s DEK, and runs `fn` with that owner's DEK context active,
 * passing the dedicated fork to `fn` so every read/write for this owner goes through an
 * `EntityManager` no other owner's context has ever touched. Used by: per-owner list-handler
 * query-merge loops (`auth/scope.ts::queryPerOwner`), BullMQ worker owner loops (Phase F2.4), and
 * the `backfill-identities` CLI (Phase F2.5).
 */
export async function withUserDek<T>(
  rootEm: EntityManager,
  userId: string,
  secretKey: string,
  fn: (em: EntityManager) => T | Promise<T>,
): Promise<T> {
  const em = rootEm.fork();
  const dek = await getUserDek(em, userId, secretKey);
  return await withDekContext(dek, () => fn(em));
}

/**
 * Runs `fn` with the instance-level master-DEK context active (no per-owner fork -- there is only
 * one master key, not one per resource). Used by the `email-settings`/`email-suppressions`/
 * `email-webhooks`/`session-settings` handlers (Phase F1), which operate on instance-level, not
 * per-user, encrypted data (`InstanceEmailSettings.config`, `EmailWebhookEvent.raw`, ...).
 */
export async function withMasterDek<T>(secretKey: string, fn: () => T | Promise<T>): Promise<T> {
  return await withDekContext(dekMasterKey(secretKey), fn);
}

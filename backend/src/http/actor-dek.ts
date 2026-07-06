import type { AppDb } from "../db/index.js";
import type { KeyProvider } from "../crypto/key-provider.js";
import { unwrapDek } from "../crypto/dek.js";
import { getUserById } from "../repositories/users.repo.js";

/**
 * Unwraps the DEK for a given user id — used by every v0 data route to
 * decrypt that user's own ciphertext fields. In v0, `resolveScope` always
 * returns the actor's own id as the sole owner, so route handlers only
 * ever need the *actor's* DEK; from v2, a route serving a grantor's data
 * would call this once per distinct owner id in `scope.ownerIds`.
 */
export async function resolveUserDek(
  db: AppDb,
  keyProvider: KeyProvider,
  userId: string,
): Promise<Buffer> {
  const user = await getUserById(db, userId);
  if (!user) throw new Error(`User ${userId} not found`);
  return unwrapDek(keyProvider, {
    dekCiphertext: user.dek_ciphertext,
    dekWrapVersion: user.dek_wrap_version,
  });
}

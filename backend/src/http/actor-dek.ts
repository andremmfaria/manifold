import type { AppDb } from "../db/index.js";
import type { KeyProvider } from "../crypto/key-provider.js";
import { unwrapDek } from "../crypto/dek.js";
import { getUserById } from "../repositories/users.repo.js";
import { getInstanceSettings } from "../repositories/instance-settings.repo.js";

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

/**
 * Unwraps the singleton instance-level DEK — used to encrypt/decrypt
 * `InstanceSettings.provider_credentials` (system-design.md §8: instance-
 * level, not per-user, but still never stored in plain application
 * config). Only ever set once bootstrap has run (Assumption 8's
 * instance_settings.dek_ciphertext, populated by tryClaimBootstrap).
 */
export async function resolveInstanceDek(db: AppDb, keyProvider: KeyProvider): Promise<Buffer> {
  const settings = await getInstanceSettings(db, null);
  if (!settings?.dek_ciphertext || settings.dek_wrap_version == null) {
    throw new Error("Instance DEK not available — has this instance been bootstrapped?");
  }
  return unwrapDek(keyProvider, {
    dekCiphertext: settings.dek_ciphertext,
    dekWrapVersion: settings.dek_wrap_version,
  });
}

import { randomUUID } from "node:crypto";
import * as argon2 from "argon2";
import type { AppDb } from "../db/index.js";
import type { KeyProvider } from "../crypto/key-provider.js";
import { createWrappedDek } from "../crypto/dek.js";
import { tryClaimBootstrap } from "../repositories/instance-settings.repo.js";
import { insertUser, type UserRow } from "../repositories/users.repo.js";

export class BootstrapAlreadyCompletedError extends Error {
  constructor() {
    super(
      "This instance has already been bootstrapped — only the first registration becomes Admin.",
    );
    this.name = "BootstrapAlreadyCompletedError";
  }
}

/**
 * First-user-becomes-Admin bootstrap (system-design.md §6), race-safe via
 * an atomic conditional update on `instance_settings.bootstrapped_at`
 * (`WHERE bootstrapped_at IS NULL`, checked by affected-row-count) — never
 * a check-then-insert race. Only the request that wins the claim proceeds
 * to create the Admin user; every other concurrent caller gets
 * {@link BootstrapAlreadyCompletedError} (mapped to HTTP 409 by the route).
 */
export async function bootstrapAdmin(
  db: AppDb,
  keyProvider: KeyProvider,
  input: { name: string; email: string; password: string },
): Promise<UserRow> {
  const now = new Date().toISOString();
  // Wrap the *instance* DEK first — cheap, and avoids doing a KeyProvider
  // round trip while holding the "won the race" claim any longer than needed.
  const instanceDek = await createWrappedDek(keyProvider);

  const won = await tryClaimBootstrap(db, now, {
    dekCiphertext: instanceDek.dekCiphertext,
    dekWrapVersion: instanceDek.dekWrapVersion,
  });
  if (!won) {
    throw new BootstrapAlreadyCompletedError();
  }

  const userDek = await createWrappedDek(keyProvider);
  const passwordHash = await argon2.hash(input.password, { type: argon2.argon2id });

  const admin: UserRow = {
    id: randomUUID(),
    name: input.name,
    email: input.email,
    password_hash: passwordHash,
    is_admin: true,
    is_active: true,
    dek_ciphertext: userDek.dekCiphertext,
    dek_wrap_version: userDek.dekWrapVersion,
    created_at: now,
  };
  await insertUser(db, admin);
  return admin;
}

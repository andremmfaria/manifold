import { createHash, createHmac } from "node:crypto";

import { txnDedupKey } from "../crypto/encryption.js";

/**
 * Transaction dedup hash formulas (`domain/sync_engine.py` `_sync_transactions`,
 * db-operation-inventory.md F10 / golden case 3+4). Two independent tiers:
 *   - Legacy: `md5(f"{connection_id}:{provider_transaction_id}")` -- pre-identity-resolution
 *     accounts, keyed per-connection (so the same physical transaction fetched via two
 *     connections produces two different legacy hashes -- expected, not a bug).
 *   - Tier 1: `HMAC-SHA256(HKDF(secret_key, info="manifold-txn-dedup"), "{identity_id}:
 *     {provider_transaction_id.strip().lower()}")` -- identity-scoped, so the same physical
 *     transaction fetched via any connection under one resolved identity collapses to one row.
 */

/** Byte-exact match to Python's `hashlib.md5(f"{connection_id}:{provider_transaction_id}".encode()).hexdigest()`. */
export function legacyDedupHash(connectionId: string, providerTransactionId: string): string {
  return createHash("md5").update(`${connectionId}:${providerTransactionId}`, "utf8").digest("hex");
}

/** Byte-exact match to Python's HMAC-SHA256 tier-1 identity dedup hash. */
export function tier1IdentityDedupHash(
  secretKey: string,
  identityId: string,
  providerTransactionId: string,
): string {
  const key = txnDedupKey(secretKey);
  const normalized = providerTransactionId.trim().toLowerCase();
  return createHmac("sha256", key).update(`${identityId}:${normalized}`, "utf8").digest("hex");
}

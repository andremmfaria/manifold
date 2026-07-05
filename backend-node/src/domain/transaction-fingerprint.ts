import { createHmac } from "node:crypto";

import { txnContentKey } from "../crypto/encryption.js";
import { tier1IdentityDedupHash } from "../db/dedup.js";

/**
 * Node port of `manifold.domain.transaction_fingerprint` (`backend/src/manifold/domain/
 * transaction_fingerprint.py`). Two-tier dedup design, ported behaviorally intact:
 *
 *   Tier 1 -- identity-scoped provider id (always active when account.identity_id is set).
 *     HMAC(manifold-txn-dedup, identity_id + ':' + normalized_provider_transaction_id)
 *     provider_transaction_id is plaintext -- no DEK needed.
 *
 *   Tier 2 -- content hash fallback (DISABLED BY DEFAULT; opt-in per identity pair).
 *     HMAC(manifold-txn-content, identity_id + ':' + amount + ':' + date + ':' + desc)
 *     Returns null when inputs are ineligible -- never silently hashes garbage.
 *
 * Tier 1's raw HMAC primitive already lives in `../db/dedup.ts` (`tier1IdentityDedupHash`,
 * Phase C, golden-case-4-verified byte-exact against Python) -- this module wraps it with
 * Python's blank/null-input short-circuiting (`compute_tier1_hash`'s `None`-return guards)
 * rather than re-deriving the HMAC itself, so there is exactly one place that computes the
 * Tier 1 preimage.
 */

const MIN_DESCRIPTION_LENGTH = 4;
const DESCRIPTION_TRUNCATE = 128;

/**
 * Trailing reference/token that MUST contain at least one digit (prevents stripping plain
 * merchant words like "LONDON" or "DIRECT"). Requires 6+ total chars with at least one digit:
 * e.g. " REF123456", " TXN001234". Byte-identical to Python's
 * `re.compile(r"\s+[A-Z0-9]*\d[A-Z0-9]{5,}$")`.
 */
const SUFFIX_PATTERN_REFERENCE = /\s+[A-Z0-9]*\d[A-Z0-9]{5,}$/;

/**
 * Trailing location codes: 1-3 uppercase letters followed by 1+ digits, e.g. " E1", " GB1",
 * " SW1A" -- must end with digits to avoid stripping words. Byte-identical to Python's
 * `re.compile(r"\s+[A-Z]{1,3}\d+$")`.
 */
const SUFFIX_PATTERN_LOCATION = /\s+[A-Z]{1,3}\d+$/;

const SUFFIX_PATTERNS = [SUFFIX_PATTERN_REFERENCE, SUFFIX_PATTERN_LOCATION];

/**
 * Normalize a transaction description for content-hash dedup.
 *
 * Returns the normalized string, or `null` if the result is too short to be a meaningful
 * discriminator (fewer than `MIN_DESCRIPTION_LENGTH` characters).
 *
 * Step order matches the Python *code*, not its docstring -- the two disagree (the docstring
 * lists lowercase before suffix-stripping; the code lowercases AFTER stripping, because the
 * suffix patterns only match uppercase). Per the task brief, code is ground truth:
 *   1. Strip leading/trailing whitespace.
 *   2. Collapse internal whitespace runs to a single space.
 *   3. Suffix-strip (up to 3 iterations, BEFORE lowercasing -- patterns match uppercase).
 *   4. Lowercase.
 *   5. Truncate to `DESCRIPTION_TRUNCATE` chars, then strip again.
 *   6. Reject if blank or shorter than `MIN_DESCRIPTION_LENGTH`.
 */
export function normalizeDescription(raw: string | null | undefined): string | null {
  if (!raw) {
    return null;
  }

  let s = raw.trim();
  s = s.replace(/\s+/g, " ");

  // Apply iteratively (up to 3 outer passes) because stripping a reference number may expose
  // a location code underneath it -- e.g. "... E1 REF123456" strips to "... E1" then "...".
  for (let i = 0; i < 3; i += 1) {
    const prev = s;
    for (const pattern of SUFFIX_PATTERNS) {
      s = s.replace(pattern, "").trim();
    }
    if (s === prev) {
      break;
    }
  }

  s = s.toLowerCase();
  s = s.slice(0, DESCRIPTION_TRUNCATE);
  s = s.trim();

  if (s.length < MIN_DESCRIPTION_LENGTH) {
    return null;
  }

  return s;
}

/**
 * Compute the Tier 1 identity-scoped dedup hash.
 *
 * Returns a 64-char hex HMAC-SHA256, or `null` if either input is blank/null. No DEK required --
 * `providerTransactionId` is plaintext.
 *
 * Preimage: `identity_id + ':' + normalized_provider_transaction_id`.
 */
export function computeTier1Hash(
  identityId: string | null | undefined,
  providerTransactionId: string | null | undefined,
  secretKey: string,
): string | null {
  if (!identityId || !providerTransactionId) {
    return null;
  }

  const normalizedTxnId = providerTransactionId.trim().toLowerCase();
  if (!normalizedTxnId) {
    return null;
  }

  // Delegates the actual HMAC to db/dedup.ts, which independently normalizes (trim+lowercase)
  // and hashes -- identical preimage, single source of truth for the HMAC computation itself.
  return tier1IdentityDedupHash(secretKey, identityId, providerTransactionId);
}

/**
 * Compute the Tier 2 content-hash fingerprint.
 *
 * Returns a 64-char hex HMAC-SHA256, or `null` if any required field is ineligible:
 *   - identityId blank/null
 *   - amount null/undefined
 *   - transactionDate blank/null
 *   - normalized description is null (too short or blank after normalization)
 *
 * Preimage: `identity_id + ':' + str(amount) + ':' + date + ':' + desc`.
 *
 * `amount` is deliberately typed `string` here, NOT `Decimal` (decimal.js) or `number`: Python's
 * `!s` (`str(Decimal(...))`) preserves trailing zeros (`str(Decimal("4.50")) == "4.50"`), but
 * decimal.js does NOT -- `new Decimal("4.50").toString() === "4.5"` (confirmed empirically;
 * decimal.js normalizes away trailing zeros at parse time, before any `toString()` call, so the
 * information is unrecoverable once wrapped in a `Decimal` instance). The only way to guarantee
 * a byte-exact preimage match against Python's stored hashes is to require the caller to pass
 * the already-formatted decimal string straight through (e.g. the raw string a provider/DB
 * yields), never routing it through `Number` or reconstructing it via decimal.js. This is a
 * narrower contract than Python's `Decimal` argument, but the alternative (accepting a
 * `Decimal`-like object) would silently reintroduce the precision loss this function exists to
 * avoid. NOTE for the sync-engine integration: `src/crypto/encrypted-types.ts`'s
 * `EncryptedDecimalType` has this exact same latent bug (`new Decimal(value).toString()` on
 * write), so amounts round-tripped through that column type are not safe inputs here without
 * capturing the original string first -- flagged as a cross-cutting finding, not fixed here
 * (out of this task's scope; owned by Phase C's crypto/entities modules).
 */
export function computeContentHash(
  identityId: string | null | undefined,
  amount: string | null | undefined,
  transactionDate: string | null | undefined,
  description: string | null | undefined,
  secretKey: string,
): string | null {
  if (!identityId) {
    return null;
  }
  if (amount === null || amount === undefined) {
    return null;
  }
  if (!transactionDate || !transactionDate.trim()) {
    return null;
  }

  const normDesc = normalizeDescription(description);
  if (normDesc === null) {
    return null;
  }

  // Normalize date: take only the date part (ISO 8601 YYYY-MM-DD) in case the provider
  // includes a time component.
  const datePart = transactionDate.trim().slice(0, 10);

  const key = txnContentKey(secretKey);
  const preimage = `${identityId}:${amount}:${datePart}:${normDesc}`;
  return createHmac("sha256", key).update(preimage, "utf8").digest("hex");
}

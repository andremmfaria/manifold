import type { EntityManager } from "@mikro-orm/core";
import { UniqueConstraintViolationException } from "@mikro-orm/core";

import { fingerprintKey } from "../crypto/encryption.js";
import {
  Account,
  AccountIdentifier,
  AccountIdentity,
  AccountIdentityAssertion,
} from "../entities/accounts.js";
import { Event } from "../entities/events.js";
import { User } from "../entities/users.js";
import { createHmac } from "node:crypto";

/**
 * Node port of `manifold.domain.account_identity` (`backend/src/manifold/domain/
 * account_identity.py`), plan §8 Phase E task 1. Source is ground truth throughout -- the plan
 * doc's guess that `_name_similarity` is "likely SequenceMatcher/difflib" is WRONG; the actual
 * Python implementation (read line-by-line below) is a trigram Jaccard overlap, ported exactly
 * as such (see `nameSimilarity`).
 *
 * All functions here take an already-DEK-scoped `EntityManager` (mirroring Python's `session`
 * parameter) -- this module never opens a DEK context itself, matching every call site in the
 * Python source (DEK context is always the caller's responsibility, e.g. the sync engine or
 * `identity-backfill.ts`).
 */

// ---------------------------------------------------------------------------
// Constants (verified byte-for-byte against account_identity.py)
// ---------------------------------------------------------------------------

/** Providers whose per-currency wallets share one IBAN -- empty until a Wise/Revolut adapter ships (§6 gate). */
export const MULTI_CURRENCY_PROVIDERS: ReadonlySet<string> = new Set();

/** Sentinel for `account_identifier.currency` on single-currency providers (column never NULL inside the UNIQUE index). */
export const CURRENCY_SENTINEL = "-";

/** Flips true in a future phase once cross-identity transaction aggregation is identity-aware. */
export const IDENTITY_AGGREGATION_ENABLED = false;

/** `(id_type, value_hmac, currency)` -- mirrors Python's `IdentifierRow` tuple alias. */
export type IdentifierRow = readonly [idType: string, valueHmac: string, currency: string];

/**
 * Minimal DTO for identity-matching inputs. Deliberately local (not the shared provider `AccountData`
 * DTO, which is owned by the not-yet-ported providers module) -- mirrors exactly the subset of
 * fields `extract_identifiers`/`_account_to_dto` touch in Python. Dedupe with a canonical
 * `AccountData` port is a follow-up once the providers phase lands (flagged in the task report).
 */
export interface AccountIdentityInput {
  providerAccountId: string;
  accountType: string;
  currency: string;
  displayName?: string | null;
  iban?: string | null;
  sortCode?: string | null;
  accountNumber?: string | null;
  /** `AccountData` has no routing field today (Python `getattr(..., "routing_number", None)`); kept for forward-compat. */
  routingNumber?: string | null;
}

// ---------------------------------------------------------------------------
// Normalization helpers
// ---------------------------------------------------------------------------

/**
 * Canonicalized IBAN or `null` if absent/invalid. Steps: strip non-alphanumerics + uppercase,
 * then validate the mod-97 ISO 7064 checksum (move first 4 chars to end, A=10..Z=35, `% 97 === 1`).
 */
export function normalizeIban(raw: string | null | undefined): string | null {
  if (!raw) {
    return null;
  }

  const candidate = raw.toUpperCase().replace(/[^A-Z0-9]/g, "");

  if (candidate.length < 5) {
    return null;
  }

  const rearranged = candidate.slice(4) + candidate.slice(0, 4);
  let numericStr = "";
  for (const c of rearranged) {
    if (c >= "A" && c <= "Z") {
      numericStr += String(c.charCodeAt(0) - "A".charCodeAt(0) + 10);
    } else {
      numericStr += c;
    }
  }

  // `numericStr` can exceed Number.MAX_SAFE_INTEGER for long IBANs -- BigInt mirrors Python's
  // arbitrary-precision `int()` exactly, never a floating-point approximation.
  if (BigInt(numericStr) % 97n !== 1n) {
    return null;
  }

  return candidate;
}

/** `sortcode:number` or `null` -- sort_code must be exactly 6 digits, account_number zero-padded to 8. */
export function normalizeScan(
  sortCode: string | null | undefined,
  accountNumber: string | null | undefined,
): string | null {
  if (!sortCode || !accountNumber) {
    return null;
  }

  const scDigits = sortCode.replace(/\D/g, "");
  const anDigits = accountNumber.replace(/\D/g, "");

  if (scDigits.length !== 6) {
    return null;
  }

  if (!anDigits) {
    return null;
  }

  const anPadded = anDigits.padStart(8, "0");
  return `${scDigits}:${anPadded}`;
}

/** `routing:number` or `null` -- both fields required, digits only. */
export function normalizeAba(
  routing: string | null | undefined,
  accountNumber: string | null | undefined,
): string | null {
  if (!routing || !accountNumber) {
    return null;
  }

  const rtDigits = routing.replace(/\D/g, "");
  const anDigits = accountNumber.replace(/\D/g, "");

  if (!rtDigits || !anDigits) {
    return null;
  }

  return `${rtDigits}:${anDigits}`;
}

/** Uppercase, trimmed currency code, or `CURRENCY_SENTINEL` for absent/empty/whitespace-only input. */
export function normalizeCurrency(currency: string | null | undefined): string {
  if (!currency || !currency.trim()) {
    return CURRENCY_SENTINEL;
  }
  return currency.trim().toUpperCase();
}

/**
 * 64-char hex HMAC-SHA256, keyed via HKDF(info="manifold-fingerprint") off the app secret.
 * Preimage `${user_id}:${id_type}:${normalized_value}` -- byte-identical to Python's
 * `compute_identifier_hmac` (`security/fingerprint.py`), cross-checked against
 * `test/crypto-parity/fingerprint.test.ts`'s golden vector.
 */
export function computeIdentifierHmac(
  userId: string,
  idType: string,
  normalizedValue: string,
  secretKey: string,
): string {
  const key = fingerprintKey(secretKey);
  const preimage = `${userId}:${idType}:${normalizedValue}`;
  return createHmac("sha256", key).update(preimage, "utf8").digest("hex");
}

// ---------------------------------------------------------------------------
// Main extraction function
// ---------------------------------------------------------------------------

/** Compute the `(id_type, value_hmac, currency)` rows for *account* (§5, §6). */
export function extractIdentifiers(
  account: AccountIdentityInput,
  userId: string,
  providerType: string,
  secretKey: string,
): IdentifierRow[] {
  const currencyDim = MULTI_CURRENCY_PROVIDERS.has(providerType)
    ? normalizeCurrency(account.currency)
    : CURRENCY_SENTINEL;

  const rows: IdentifierRow[] = [];

  const normIban = normalizeIban(account.iban);
  if (normIban !== null) {
    rows.push(["iban", computeIdentifierHmac(userId, "iban", normIban, secretKey), currencyDim]);
  }

  const normScan = normalizeScan(account.sortCode, account.accountNumber);
  if (normScan !== null) {
    rows.push(["scan", computeIdentifierHmac(userId, "scan", normScan, secretKey), currencyDim]);
  }

  // AccountIdentityInput has no routing field populated by any current provider -- this branch
  // never fires today (mirrors Python's `getattr(account, "routing_number", None)` dead branch).
  const routing = account.routingNumber ?? null;
  const normAba = normalizeAba(routing, routing ? account.accountNumber : null);
  if (normAba !== null) {
    rows.push(["aba", computeIdentifierHmac(userId, "aba", normAba, secretKey), currencyDim]);
  }

  return rows;
}

// ---------------------------------------------------------------------------
// Phase 3 -- identity matching + merge
// ---------------------------------------------------------------------------

/** SELECT the live (non-retired) identifier row, or `null` if absent. */
async function selectIdentifier(
  em: EntityManager,
  userId: string,
  idType: string,
  valueHmac: string,
  currency: string,
): Promise<AccountIdentifier | null> {
  return em.findOne(AccountIdentifier, {
    user: userId,
    idType,
    valueHmac,
    currency,
    retiredAt: null,
  } as never);
}

/**
 * Portable get-or-create for an `AccountIdentifier` row (§4.2). SELECT first; on miss, INSERT
 * inside a nested transaction (`em.transactional()`, which MikroORM 7.1.5 translates into a real
 * `SAVEPOINT`/`RELEASE SAVEPOINT` on sqlite, PostgreSQL, AND MariaDB -- empirically confirmed via
 * a throwaway query-logger script against this repo's docker sqlite/pg/mariadb during this port
 * (`begin` / `savepoint trx1` / `release savepoint trx1` / `commit` observed on all three
 * dialects), so no raw-driver-connection fallback is needed for the plan's amended savepoint
 * requirement. On a concurrent-first-sight race, the loser catches
 * `UniqueConstraintViolationException` (MikroORM translates the nested transaction's rollback to
 * savepoint automatically before the error propagates), then re-SELECTs to return the winner's row
 * -- mirrors Python's `begin_nested()` + `IntegrityError` catch exactly (golden case 7).
 */
async function getOrInsertIdentifier(
  em: EntityManager,
  identityId: string,
  userId: string,
  idType: string,
  valueHmac: string,
  currency: string,
  now: Date,
): Promise<AccountIdentifier> {
  const existing = await selectIdentifier(em, userId, idType, valueHmac, currency);
  if (existing !== null) {
    return existing;
  }

  try {
    return await em.transactional(async (trx) => {
      const row = trx.create(AccountIdentifier, {
        identity: trx.getReference(AccountIdentity, identityId),
        user: trx.getReference(User, userId),
        idType,
        valueHmac,
        currency,
        lastSeenAt: now,
        retiredAt: null,
        mergedFromIdentity: null,
        createdAt: now,
      } as never);
      await trx.flush();
      return row;
    });
  } catch (err) {
    if (err instanceof UniqueConstraintViolationException) {
      const winner = await selectIdentifier(em, userId, idType, valueHmac, currency);
      if (winner !== null) {
        return winner;
      }
    }
    throw err;
  }
}

/** Recompute `master_account_id` for *identityId* as the oldest member account (caller flushes). */
async function recomputeMaster(em: EntityManager, identityId: string): Promise<void> {
  const members = await em.find(Account, { identity: identityId } as never, {
    orderBy: { createdAt: "asc", id: "asc" },
  });
  const identity = await em.findOne(AccountIdentity, { id: identityId });
  if (identity !== null) {
    identity.masterAccount = members.length > 0 ? members[0] : null;
  }
}

/**
 * Merge *loserIds* into *survivorId* in-place (§3.1). Runs inside the caller's transaction -- a
 * crash rolls back cleanly. Exported (not `_`-private, matching Python's own test suite, which
 * calls `_merge_identities` directly) so the ported retire-don't-delete test can call it in isolation.
 */
export async function mergeIdentities(
  em: EntityManager,
  survivorId: string,
  loserIds: string[],
  trigger: string,
  userId: string,
): Promise<void> {
  const now = new Date();

  for (const loserId of loserIds) {
    const loserIdentifiers = await em.find(AccountIdentifier, {
      identity: loserId,
      retiredAt: null,
    } as never);

    for (const ident of loserIdentifiers) {
      const survivorHas = await em.findOne(AccountIdentifier, {
        user: String(ident.user.id),
        idType: ident.idType,
        valueHmac: ident.valueHmac,
        currency: ident.currency,
        identity: survivorId,
        retiredAt: null,
      } as never);

      if (survivorHas !== null) {
        // Collision -- retire the loser row; keep the survivor's row active.
        ident.retiredAt = now;
        if (ident.mergedFromIdentity == null) {
          ident.mergedFromIdentity = em.getReference(AccountIdentity, loserId);
        }
      } else {
        // Safe to re-point.
        ident.identity = em.getReference(AccountIdentity, survivorId);
        if (ident.mergedFromIdentity == null) {
          ident.mergedFromIdentity = em.getReference(AccountIdentity, loserId);
        }
      }
    }

    // Step 3: re-point account rows.
    await em.nativeUpdate(
      Account,
      { identity: loserId } as never,
      { identity: survivorId } as never,
    );

    // Step 5: tombstone the loser.
    const loserIdentity = await em.findOne(AccountIdentity, { id: loserId });
    if (loserIdentity !== null) {
      loserIdentity.mergedInto = em.getReference(AccountIdentity, survivorId);
      loserIdentity.mergedAt = now;
    }
  }

  await em.flush();

  // Step 4: recompute survivor's master_account_id.
  await recomputeMaster(em, survivorId);
  await em.flush();

  // Step 6: emit identity_merged event.
  const anchorAccount = await em.findOne(Account, { identity: survivorId } as never);
  em.create(Event, {
    eventType: "identity_merged",
    sourceType: "observed",
    account: anchorAccount ?? null,
    user: em.getReference(User, userId),
    payload: { survivor: survivorId, absorbed: loserIds, trigger },
    occurredAt: now,
    recordedAt: now,
  } as never);
  await em.flush();
}

/**
 * Bind *account* to an `AccountIdentity` via its extracted identifier rows (§3.1's 0/1/>=2 match
 * resolution). Modifies `account.identity` in place; the caller must flush/commit (matches
 * Python's contract exactly).
 */
export async function resolveAccountIdentity(
  em: EntityManager,
  account: Account,
  identifierRows: IdentifierRow[],
  userId: string,
): Promise<void> {
  const now = new Date();

  if (identifierRows.length === 0) {
    // Zero identifiers -- falls back to the per-connection unique constraint; account stays
    // identity-less until a backfill or manual merge.
    return;
  }

  // -------------------------------------------------------------------------
  // Phase A: insert-or-get each identifier; collect matched identity ids.
  // -------------------------------------------------------------------------
  let provisionalIdentityId: string | null = null;
  const matchedIdentityIds = new Set<string>();
  const liveIdentifierRows: AccountIdentifier[] = [];

  for (const [idType, valueHmac, currency] of identifierRows) {
    let targetIdentityId = account.identity ? String(account.identity.id) : provisionalIdentityId;

    if (targetIdentityId === null) {
      const newIdentity = em.create(AccountIdentity, {
        user: em.getReference(User, userId),
        masterAccount: account,
        origin: "auto",
      } as never);
      await em.flush();
      provisionalIdentityId = newIdentity.id;
      targetIdentityId = provisionalIdentityId;
    }

    const identRow = await getOrInsertIdentifier(
      em,
      targetIdentityId,
      userId,
      idType,
      valueHmac,
      currency,
      now,
    );

    if (identRow.retiredAt != null) {
      // Retired identifier -- skip; acts as if absent (§4.4).
      continue;
    }

    identRow.lastSeenAt = now;

    matchedIdentityIds.add(String(identRow.identity.id));
    liveIdentifierRows.push(identRow);
  }

  if (liveIdentifierRows.length === 0) {
    // All identifiers were retired -- treat as zero-identifier; clean up the provisional identity.
    if (provisionalIdentityId !== null) {
      const prov = await em.findOne(AccountIdentity, { id: provisionalIdentityId });
      if (prov !== null) {
        em.remove(prov);
      }
    }
    return;
  }

  await em.flush();

  // -------------------------------------------------------------------------
  // Phase B: resolve based on matched-identity-id count.
  // -------------------------------------------------------------------------
  const liveIdentityIds = new Set<string>();
  for (const iid of matchedIdentityIds) {
    const live = await em.findOne(AccountIdentity, { id: iid, mergedInto: null } as never);
    if (live !== null) {
      liveIdentityIds.add(iid);
    } else {
      const identity = await em.findOne(AccountIdentity, { id: iid });
      if (identity !== null && identity.mergedInto != null) {
        liveIdentityIds.add(String(identity.mergedInto.id));
      }
    }
  }

  if (liveIdentityIds.size === 0) {
    // Shouldn't happen -- we just inserted/read identifiers -- but guard it, matching Python.
    return;
  }

  if (liveIdentityIds.size === 1) {
    // 0-match (new identity) OR 1-match (bound to existing).
    const winnerId = [...liveIdentityIds][0];

    if (provisionalIdentityId !== null && provisionalIdentityId !== winnerId) {
      const prov = await em.findOne(AccountIdentity, { id: provisionalIdentityId });
      if (prov !== null) {
        em.remove(prov);
        await em.flush();
      }
      // Accrete any new identifiers (those that pointed to provisional) onto the winner instead.
      await em.nativeUpdate(
        AccountIdentifier,
        { identity: provisionalIdentityId } as never,
        { identity: winnerId } as never,
      );
    }

    account.identity = em.getReference(AccountIdentity, winnerId);

    await recomputeMaster(em, winnerId);
    await em.flush();
    return;
  }

  // >=2 live identities matched -- merge required.
  // ---------------------------------------------------------------------
  // Step 0: honour do_not_merge assertions (conservative cluster-wide skip).
  // ---------------------------------------------------------------------
  const accountIdsPerIdentity = new Map<string, string[]>();
  for (const iid of liveIdentityIds) {
    const rows = await em.find(Account, { identity: iid, user: userId } as never, {
      fields: ["id"],
    });
    accountIdsPerIdentity.set(
      iid,
      rows.map((r) => String(r.id)),
    );
  }

  let suppressed = false;
  const identityList = [...liveIdentityIds].sort();
  suppressionCheck: for (let i = 0; i < identityList.length; i++) {
    for (let j = i + 1; j < identityList.length; j++) {
      const acctsA = accountIdsPerIdentity.get(identityList[i]) ?? [];
      const acctsB = accountIdsPerIdentity.get(identityList[j]) ?? [];
      for (const acctA of acctsA) {
        for (const acctB of acctsB) {
          const aCanonical = acctA < acctB ? acctA : acctB;
          const bCanonical = acctA < acctB ? acctB : acctA;
          const assertion = await em.findOne(AccountIdentityAssertion, {
            user: userId,
            kind: "do_not_merge",
            accountA: aCanonical,
            accountB: bCanonical,
          } as never);
          if (assertion !== null) {
            suppressed = true;
            break suppressionCheck;
          }
        }
      }
    }
  }

  if (suppressed) {
    // Leave identities separate; bind account to its existing identity (or the provisional one).
    if (!account.identity && provisionalIdentityId !== null) {
      account.identity = em.getReference(AccountIdentity, provisionalIdentityId);
      await recomputeMaster(em, provisionalIdentityId);
    }
    await em.flush();
    return;
  }

  // -----------------------------------------------------------------------
  // Step 1: survivor = identity of oldest Account by created_at; tie-break smallest identity UUID.
  // -----------------------------------------------------------------------
  let oldestAccount: Account | null = null;
  let oldestIdentityId: string | null = null;

  for (const iid of liveIdentityIds) {
    const candidates = await em.find(Account, { identity: iid, user: userId } as never, {
      orderBy: { createdAt: "asc", id: "asc" },
      limit: 1,
    });
    const candidate = candidates[0];
    if (candidate) {
      if (
        oldestAccount === null ||
        candidate.createdAt.getTime() < oldestAccount.createdAt.getTime() ||
        (candidate.createdAt.getTime() === oldestAccount.createdAt.getTime() &&
          iid < String(oldestIdentityId))
      ) {
        oldestAccount = candidate;
        oldestIdentityId = iid;
      }
    }
  }

  if (oldestIdentityId === null) {
    // No member accounts -- fall back to smallest UUID as survivor.
    oldestIdentityId = [...liveIdentityIds].sort()[0];
  }

  const survivorId = oldestIdentityId;
  const loserIds = [...liveIdentityIds].filter((iid) => iid !== survivorId);

  // If the provisional identity isn't among the live set at all, delete it.
  if (provisionalIdentityId !== null && !liveIdentityIds.has(provisionalIdentityId)) {
    const prov = await em.findOne(AccountIdentity, { id: provisionalIdentityId });
    if (prov !== null) {
      em.remove(prov);
      await em.flush();
    }
  }

  await mergeIdentities(em, survivorId, loserIds, "auto", userId);

  account.identity = em.getReference(AccountIdentity, survivorId);
  await em.flush();
}

// ---------------------------------------------------------------------------
// Phase 6 -- assertion writers
// ---------------------------------------------------------------------------

/**
 * Idempotently write an assertion of *kind* for the canonical-ordered pair (min/max UUID string).
 * Deletes any contradicting assertion of the opposite kind first. Exported (matches Python's own
 * test suite calling `_write_assertion` directly).
 */
export async function writeAssertion(
  em: EntityManager,
  userId: string,
  kind: "same" | "do_not_merge",
  accountAId: string,
  accountBId: string,
): Promise<void> {
  const a = accountAId < accountBId ? accountAId : accountBId;
  const b = accountAId < accountBId ? accountBId : accountAId;
  const oppositeKind = kind === "same" ? "do_not_merge" : "same";

  const existingOpposite = await em.find(AccountIdentityAssertion, {
    user: userId,
    kind: oppositeKind,
    accountA: a,
    accountB: b,
  } as never);
  for (const row of existingOpposite) {
    em.remove(row);
  }

  const existingSame = await em.findOne(AccountIdentityAssertion, {
    user: userId,
    kind,
    accountA: a,
    accountB: b,
  } as never);
  if (existingSame === null) {
    em.create(AccountIdentityAssertion, {
      user: em.getReference(User, userId),
      kind,
      accountA: em.getReference(Account, a),
      accountB: em.getReference(Account, b),
    } as never);
  }
  await em.flush();
}

/** Return `account.identity`, minting a singleton identity if null (Phase 6 manual merge). */
async function ensureSingletonIdentity(
  em: EntityManager,
  account: Account,
  userId: string,
): Promise<string> {
  if (account.identity) {
    const currentId = String(account.identity.id);
    const identity = await em.findOne(AccountIdentity, { id: currentId });
    if (identity !== null && identity.mergedInto == null) {
      return currentId;
    }
    if (identity !== null && identity.mergedInto != null) {
      const followedId = String(identity.mergedInto.id);
      account.identity = em.getReference(AccountIdentity, followedId);
      await em.flush();
      return followedId;
    }
  }

  const newIdentity = em.create(AccountIdentity, {
    user: em.getReference(User, userId),
    masterAccount: account,
    origin: "manual",
  } as never);
  account.identity = newIdentity;
  await em.flush();
  return newIdentity.id;
}

/**
 * Merge >=2 accounts into one identity (manual user action, §13.3). Returns the survivor identity
 * id. Function form (not a class) -- this codebase has no class-based domain services anywhere
 * else (crypto/db/store modules are all plain exported functions); porting
 * `IdentityMergeService.merge` as a function matches the established convention rather than
 * introducing the only class in the module.
 */
export async function mergeAccounts(
  em: EntityManager,
  userId: string,
  accountIds: string[],
): Promise<string> {
  if (accountIds.length < 2) {
    throw new Error("merge requires at least 2 accounts");
  }

  const accounts: Account[] = [];
  for (const aid of accountIds) {
    const acct = await em.findOne(Account, { id: aid, user: userId } as never);
    if (acct === null) {
      throw new Error(`account ${aid} not found for user ${userId}`);
    }
    accounts.push(acct);
  }

  for (const acct of accounts) {
    await ensureSingletonIdentity(em, acct, userId);
  }

  for (let i = 0; i < accounts.length; i++) {
    for (let j = i + 1; j < accounts.length; j++) {
      await writeAssertion(em, userId, "same", String(accounts[i].id), String(accounts[j].id));
    }
  }

  const oldestAcct = accounts.reduce((oldest, cur) => {
    if (cur.createdAt.getTime() < oldest.createdAt.getTime()) return cur;
    if (
      cur.createdAt.getTime() === oldest.createdAt.getTime() &&
      String(cur.id) < String(oldest.id)
    ) {
      return cur;
    }
    return oldest;
  });
  const survivorId = String(oldestAcct.identity!.id);

  const allIdentityIds = new Set(accounts.map((a) => String(a.identity!.id)));
  const loserIds = [...allIdentityIds].filter((iid) => iid !== survivorId);

  if (loserIds.length > 0) {
    await mergeIdentities(em, survivorId, loserIds, "manual", userId);
  }

  const survivor = await em.findOne(AccountIdentity, { id: survivorId });
  if (survivor !== null) {
    survivor.origin = "manual";
  }

  await recomputeMaster(em, survivorId);
  await em.flush();

  return survivorId;
}

/**
 * Peel one pre-merge origin group out of a merged identity (§13.4). Function form (see
 * `mergeAccounts` doc comment for why this isn't a class). Returns a best-effort-reversibility
 * caveat string, OR (for the bridge-account case) an early caveat explaining why nothing moved.
 */
export async function unmergeAccount(
  em: EntityManager,
  userId: string,
  accountId: string,
  secretKey: string,
): Promise<string> {
  const account = await em.findOne(Account, { id: accountId, user: userId } as never);
  if (account === null) {
    throw new Error(`account ${accountId} not found for user ${userId}`);
  }
  if (!account.identity) {
    throw new Error(`account ${accountId} has no identity to unmerge from`);
  }

  const identityId = String(account.identity.id);

  const currentIdentity = await em.findOne(AccountIdentity, {
    id: identityId,
    mergedInto: null,
  } as never);
  if (currentIdentity === null) {
    throw new Error(`identity ${identityId} is a tombstone -- cannot unmerge`);
  }

  const liveIdentifiers = await em.find(AccountIdentifier, {
    identity: identityId,
    retiredAt: null,
  } as never);

  // Group identifiers by origin: merged_from_identity if set, else "native" to this identity.
  const originGroups = new Map<string, AccountIdentifier[]>();
  for (const ident of liveIdentifiers) {
    const originKey =
      ident.mergedFromIdentity != null ? String(ident.mergedFromIdentity.id) : identityId;
    const group = originGroups.get(originKey) ?? [];
    group.push(ident);
    originGroups.set(originKey, group);
  }

  const retiredCollisionRows = await em.find(AccountIdentifier, {
    identity: identityId,
    retiredAt: { $ne: null },
    mergedFromIdentity: { $ne: null },
  } as never);

  const toDto = (acct: Account): AccountIdentityInput => ({
    providerAccountId: String(acct.providerAccountId),
    accountType: String(acct.accountType),
    currency: String(acct.currency),
    displayName: acct.displayName ?? null,
    iban: acct.iban ?? null,
    sortCode: acct.sortCode ?? null,
    accountNumber: acct.accountNumber ?? null,
  });

  // provider_type hard-coded to "json" -- only user_id + values matter for matching
  // (MULTI_CURRENCY_PROVIDERS is empty), mirrors Python exactly.
  const accountHmacs = new Set(
    extractIdentifiers(toDto(account), userId, "json", secretKey).map((r) => r[1]),
  );

  let peelOriginKey: string | null = null;

  if (accountHmacs.size > 0) {
    const groupHit = new Map<string, Set<string>>();
    for (const [originKey, groupIdents] of originGroups) {
      const groupHmacs = new Set(groupIdents.map((g) => g.valueHmac));
      const overlap = [...accountHmacs].filter((h) => groupHmacs.has(h));
      if (overlap.length > 0) {
        groupHit.set(originKey, new Set(overlap));
      }
    }

    if (groupHit.size === 1) {
      peelOriginKey = [...groupHit.keys()][0];
    } else if (groupHit.size > 1) {
      // Account straddles multiple groups -> bridge account; stays with survivor.
      return (
        "Account is a bridge across multiple groups and cannot be unmerged " +
        "without splitting evidence. It remains with the current identity."
      );
    }
  }

  if (peelOriginKey === null) {
    // No identifier overlap (zero-identifier account or no group hit) -- mint fresh.
    peelOriginKey = "__native__";
  }

  const allAccounts = await em.find(Account, { identity: identityId, user: userId } as never);

  const peelAccounts: Account[] = [];
  const stayAccounts: Account[] = [];

  for (const acct of allAccounts) {
    const acctHmacs = new Set(
      extractIdentifiers(toDto(acct), userId, "json", secretKey).map((r) => r[1]),
    );

    if (peelOriginKey === "__native__") {
      if (String(acct.id) === accountId) {
        peelAccounts.push(acct);
      } else {
        stayAccounts.push(acct);
      }
      continue;
    }

    const groupHmacs = new Set((originGroups.get(peelOriginKey) ?? []).map((g) => g.valueHmac));

    if (acctHmacs.size === 0) {
      if (String(acct.id) === accountId) {
        peelAccounts.push(acct);
      } else {
        stayAccounts.push(acct);
      }
      continue;
    }

    const overlap = [...acctHmacs].some((h) => groupHmacs.has(h));
    const otherGroupOverlap = [...acctHmacs].some((h) => !groupHmacs.has(h));

    if (overlap && otherGroupOverlap) {
      // Bridge account -- stays with survivor.
      stayAccounts.push(acct);
    } else if (overlap) {
      peelAccounts.push(acct);
    } else {
      stayAccounts.push(acct);
    }
  }

  const now = new Date();
  let resurrectedId: string;

  if (peelOriginKey === "__native__" || peelOriginKey === identityId) {
    // Genuinely native group -- mint a fresh identity.
    const fresh = em.create(AccountIdentity, {
      user: em.getReference(User, userId),
      masterAccount: null,
      origin: "manual",
    } as never);
    await em.flush();
    resurrectedId = fresh.id;
  } else {
    const tombstone = await em.findOne(AccountIdentity, { id: peelOriginKey });
    if (tombstone === null) {
      // Tombstone missing (shouldn't happen) -- mint fresh.
      const fresh = em.create(AccountIdentity, {
        user: em.getReference(User, userId),
        masterAccount: null,
        origin: "manual",
      } as never);
      await em.flush();
      resurrectedId = fresh.id;
    } else {
      // Resurrect the tombstone: clear merged_into / merged_at.
      tombstone.mergedInto = null;
      tombstone.mergedAt = null;
      resurrectedId = peelOriginKey;
      await em.flush();

      // Re-point the peel group's live identifiers back; clear merged_from_identity for
      // immediately-homed rows (their home is back).
      for (const ident of originGroups.get(peelOriginKey) ?? []) {
        ident.identity = em.getReference(AccountIdentity, resurrectedId);
        if (
          ident.mergedFromIdentity != null &&
          String(ident.mergedFromIdentity.id) === peelOriginKey
        ) {
          ident.mergedFromIdentity = null;
        }
      }

      // Resurrect retired-on-collision rows that originated from this peel group.
      for (const retRow of retiredCollisionRows) {
        if (
          retRow.mergedFromIdentity != null &&
          String(retRow.mergedFromIdentity.id) === peelOriginKey
        ) {
          retRow.retiredAt = null;
          retRow.identity = em.getReference(AccountIdentity, resurrectedId);
          retRow.mergedFromIdentity = null;
        }
      }

      await em.flush();
    }
  }

  // Re-point peel accounts to the resurrected identity.
  for (const acct of peelAccounts) {
    acct.identity = em.getReference(AccountIdentity, resurrectedId);
  }
  await em.flush();

  await recomputeMaster(em, resurrectedId);
  await recomputeMaster(em, identityId);
  await em.flush();

  // Write do_not_merge between peel and stay accounts.
  const peelIds = peelAccounts.map((a) => String(a.id));
  const stayIds = stayAccounts.map((a) => String(a.id));

  for (const pid of peelIds) {
    for (const sid of stayIds) {
      const aCan = pid < sid ? pid : sid;
      const bCan = pid < sid ? sid : pid;

      const sameRows = await em.find(AccountIdentityAssertion, {
        user: userId,
        kind: "same",
        accountA: aCan,
        accountB: bCan,
      } as never);
      for (const row of sameRows) {
        em.remove(row);
      }
      await em.flush();

      await writeAssertion(em, userId, "do_not_merge", pid, sid);
    }
  }

  return (
    "Unmerge is best-effort. Identifiers accreted while merged, " +
    "and any Phase-5 transaction-dedup decisions, may not fully re-split. " +
    "Review balances after unmerge."
  );
}

// ---------------------------------------------------------------------------
// Phase 6 -- suggestions
// ---------------------------------------------------------------------------

/**
 * Trigram-Jaccard character-overlap similarity between two display names. Ported EXACTLY as the
 * Python source implements it (`_name_similarity` in `account_identity.py`) -- NOT
 * `difflib.SequenceMatcher`, despite the plan doc's "likely SequenceMatcher" guess; the actual
 * code builds a set of every 3-char substring (or the whole lowercased/trimmed string itself, if
 * shorter than 3 chars) and returns `|intersection| / |union|`.
 */
export function nameSimilarity(a: string | null | undefined, b: string | null | undefined): number {
  if (!a || !b) {
    return 0.0;
  }
  const an = a.toLowerCase().trim();
  const bn = b.toLowerCase().trim();
  if (an === bn) {
    return 1.0;
  }

  const trigrams = (s: string): Set<string> => {
    if (s.length >= 3) {
      const out = new Set<string>();
      for (let i = 0; i <= s.length - 3; i++) {
        out.add(s.slice(i, i + 3));
      }
      return out;
    }
    return new Set([s]);
  };

  const tgA = trigrams(an);
  const tgB = trigrams(bn);
  const union = new Set([...tgA, ...tgB]);
  if (union.size === 0) {
    return 0.0;
  }
  let intersectionSize = 0;
  for (const t of tgA) {
    if (tgB.has(t)) {
      intersectionSize++;
    }
  }
  return intersectionSize / union.size;
}

export interface MergeSuggestion {
  accountAId: string;
  accountBId: string;
  score: number;
  reasons: string[];
}

/**
 * Score candidate account pairs for a potential manual merge (§13.6). Never mutates any identity;
 * threshold `score >= 0.8`; same-provider-type gate required (not scored); do_not_merge and
 * already-merged pairs suppressed.
 */
export async function suggestMerges(em: EntityManager, userId: string): Promise<MergeSuggestion[]> {
  const accounts = await em.find(Account, { user: userId, isActive: true } as never, {
    populate: ["providerConnection"],
  });

  if (accounts.length < 2) {
    return [];
  }

  const dnmRows = await em.find(AccountIdentityAssertion, {
    user: userId,
    kind: "do_not_merge",
  } as never);
  const dnmPairs = new Set(dnmRows.map((a) => `${String(a.accountA.id)} ${String(a.accountB.id)}`));

  const suggestions: MergeSuggestion[] = [];

  for (let i = 0; i < accounts.length; i++) {
    for (let j = i + 1; j < accounts.length; j++) {
      const acctI = accounts[i];
      const acctJ = accounts[j];
      const idI = String(acctI.id);
      const idJ = String(acctJ.id);
      const aId = idI < idJ ? idI : idJ;
      const bId = idI < idJ ? idJ : idI;

      if (dnmPairs.has(`${aId} ${bId}`)) {
        continue;
      }

      if (
        acctI.identity != null &&
        acctJ.identity != null &&
        String(acctI.identity.id) === String(acctJ.identity.id)
      ) {
        continue;
      }

      // Provider institution must match (required gate, not scored).
      if (acctI.providerConnection.providerType !== acctJ.providerConnection.providerType) {
        continue;
      }

      const reasons: string[] = [];
      let score = 0;

      const nameSim = nameSimilarity(acctI.displayName, acctJ.displayName);
      score += nameSim * 0.5;
      if (nameSim >= 0.7) {
        reasons.push(`similar_name (${nameSim.toFixed(2)})`);
      }

      if (acctI.accountType && acctJ.accountType && acctI.accountType === acctJ.accountType) {
        score += 0.2;
        reasons.push("same_account_type");
      }

      if (acctI.currency && acctJ.currency && acctI.currency === acctJ.currency) {
        score += 0.2;
        reasons.push("same_currency");
      }

      // provider_type match (weight 0.1 -- already gated above).
      score += 0.1;
      reasons.push("same_provider");

      if (score >= 0.8) {
        suggestions.push({
          accountAId: aId,
          accountBId: bId,
          score: Math.round(score * 10000) / 10000,
          reasons,
        });
      }
    }
  }

  suggestions.sort((x, y) => y.score - x.score);
  return suggestions;
}

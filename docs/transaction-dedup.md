# Transaction Deduplication Strategy

Manifold deduplicates transactions at sync time using a layered strategy anchored on account identity. "Same account" means an `AccountIdentity` node; "same transaction" means a hash keyed by that identity. Two invariants hold throughout:

1. An account is unique per provider — one physical bank account is connected through exactly one provider connection.
2. Destructive collapse (one row replacing another) only happens on deterministic keys, never on a probabilistic or content-based signal.

For background on the account identity data model, identifier normalization, and the merge/unmerge API, see [`docs/account-identity.md`](account-identity.md).

---

## Layer 0 — Account Identity Resolution (bootstrap)

Transaction dedup hangs off account identity. Before any transaction hash can be computed, the sync engine must bind each `Account` row to an `AccountIdentity` node.

`resolve_account_identity` (`domain/account_identity.py`, line 423) is called from `SyncEngine._sync_accounts` (`domain/sync_engine.py`, line 238) immediately after each `Account` row is upserted. It modifies `account.identity_id` in place; the sync engine is responsible for the subsequent flush.

### Strong identifiers

Three identifier types are supported. Each value is normalized and then hashed with a keyed HMAC (`compute_identifier_hmac` in `security/fingerprint.py`) — the raw value is never stored.

| Type | Normalization | Canonical form |
|---|---|---|
| **IBAN** | Strip non-alphanumeric, uppercase; validate ISO 7064 mod-97 checksum | As stripped+uppercased string |
| **SCAN** (UK sort-code + account-number) | Strip non-digits from sort code (require 6 digits); strip non-digits from account number, zero-pad to 8 digits | `"NNNNNN:NNNNNNNN"` |
| **ABA** (US routing + account-number) | Strip non-digits from both fields | `"routing:number"` |

ABA: the `AccountData` DTO has no `routing_number` field in the current provider set, so the ABA branch is implemented but never fires for current providers.

### Matching

- **0 identifiers extracted**: the account is left identity-less and falls back to the legacy per-connection dedup path (see Layer 1 below).
- **1 live identity matched**: the account is bound to that identity.
- **≥2 live identities matched**: `_merge_identities(trigger="auto")` is called; the survivor is the identity whose oldest member `Account` (by `created_at`, tie-break: smallest UUID) is the oldest in the cluster. A `do_not_merge` `AccountIdentityAssertion` for any pair in the cluster vetoes the entire auto-merge.

This auto-resolution unifies the same physical account seen by two different connections, provided both expose at least one matching strong identifier.

---

## Uniqueness Keys

Migration `0006_txn_dedup` (`domain/transaction.py`, `__table_args__`) defines the following constraints on the `transactions` table:

| Constraint name | Columns | Type |
|---|---|---|
| `uq_transactions_dedup_hash` | `dedup_hash` | UNIQUE |
| `uq_transactions_identity_dedup_hash` | `identity_dedup_hash` | UNIQUE |
| `uq_transactions_account_provider_txn` | `(account_id, provider_transaction_id)` | UNIQUE |
| `ix_transactions_content_hash` | `content_hash` | Non-unique index |

`String(64)` is used for both hash columns (not `Text`) because MariaDB rejects `TEXT` in a `UNIQUE` constraint without a prefix length or silently degrades to a `USING HASH` index. `NULL` values are excluded from uniqueness on all three supported backends (SQL standard §4.15.2), so unresolved rows never collide with each other on the unique hash columns.

---

## Layer 1 — Legacy Per-Connection Hash (`dedup_hash`)

```
MD5(f"{connection_id}:{provider_transaction_id}")
```

Computed in `SyncEngine._sync_transactions` (`domain/sync_engine.py`, line 336) for every incoming transaction, unconditionally. Scope: per provider connection. Cannot deduplicate across connections.

This is the dedup key used **only** when `account.identity_id` is `NULL` (the account has no resolved identity). The behavior on this path is identical to pre-Phase-5 operation, preserving full backward compatibility.

---

## Tier 1 — Identity-Scoped Hash (`identity_dedup_hash`) — Primary Key

`compute_tier1_hash` (`domain/transaction_fingerprint.py`, line 118):

```
HMAC("manifold-txn-dedup", identity_id + ':' + normalized_provider_transaction_id)
```

- The HKDF key is derived from `EncryptionService._derive` with the label `b"manifold-txn-dedup"`. This label is structurally disjoint from the identifier fingerprint label (`b"manifold-fingerprint"`) and the Tier 2 label (`b"manifold-txn-content"`).
- `provider_transaction_id` is normalized by stripping and lowercasing. No DEK is required — it is stored as plaintext.
- Returns `None` if either input is blank; a `None` tier1_hash routes the transaction to the legacy path regardless of whether an identity exists.
- Scope: per `AccountIdentity`. Two connections under the same identity reporting the same `provider_transaction_id` produce the same `identity_dedup_hash` and collapse to one row.

---

## Tier 2 — Content Hash (`content_hash`) — Instrumentation Only

`compute_content_hash` (`domain/transaction_fingerprint.py`, line 148):

```
HMAC("manifold-txn-content", identity_id + ':' + str(amount) + ':' + date[:10] + ':' + normalize_description(description))
```

- Computed from already-decrypted plaintext values while the DEK context is active at sync time.
- `normalize_description` (`domain/transaction_fingerprint.py`, line 74): strip/collapse whitespace; strip common trailing reference-number patterns (requires ≥1 digit in the matched token) and location codes (1–3 uppercase letters followed by digits) iteratively up to 3 passes; lowercase; truncate to 128 characters; return `None` if the result is shorter than 4 characters.
- `identity_id` is in the preimage, so `content_hash` is strictly intra-identity and cannot compare transactions across different `AccountIdentity` nodes.
- Stored in `Transaction.content_hash` with a non-unique index only. It carries **no `UNIQUE` constraint** and is **not used as a dedup match key**. It is instrumentation for future opt-in dedup, not an authoritative collapse key.

---

## Sync-Time Algorithm

`SyncEngine._sync_transactions` (`domain/sync_engine.py`, lines 305–541) processes each incoming transaction from the provider as follows.

### Per-transaction hash computation

```
legacy_dedup_hash = MD5(f"{connection_id}:{provider_transaction_id}")
tier1_hash = compute_tier1_hash(identity_id, provider_transaction_id)  # None if no identity
content_hash_val = compute_content_hash(identity_id, amount, date, description)  # None if no identity or ineligible
```

### Tier 1 path (account has an identity)

When `tier1_hash` is not `None`:

1. **Primary lookup**: select a row where `identity_dedup_hash == tier1_hash`. This is the standard cross-connection dedup case — both connections fetched the same transaction after identity unification.
2. **Secondary lookup** (if primary finds nothing): select a row where `account_id == account.id AND provider_transaction_id == item.provider_transaction_id`. This catches rows written before the account had an `identity_id` (they have `identity_dedup_hash = NULL`, so the primary lookup never fires for them).
3. **No row found** → genuinely new transaction; insert via upsert on `["identity_dedup_hash"]` with `identity_dedup_hash`, `dedup_hash`, and `content_hash` all populated.
4. **Row found** → dedup hit; apply two guards then update in place:
   - **Identity-mismatch guard**: if the matched row's account belongs to a different identity than the incoming transaction, log `tier1_identity_mismatch_skipped` at WARNING and skip. This guards against hash collisions or identity mis-merges.
   - **Post-merge stale-duplicate collapse**: the incoming `legacy_dedup_hash` may already be held by a different row — a stale copy from when this connection's account lived under a separate identity before the merge. If such a stale row exists (detected by `dedup_hash == legacy_dedup_hash AND id != existing_row.id`), it is deleted before writing `legacy_dedup_hash` onto the survivor. This prevents a `uq_transactions_dedup_hash` violation. The deletion is logged as `tier1_collapse_stale_duplicate` and is idempotent (no-op if the stale row was already removed by a prior re-sync).
   - Mutable fields are then refreshed on the existing row in Python (no new row inserted).

Updates are done in Python rather than via a database `ON CONFLICT DO UPDATE` to avoid upsert-syntax differences across SQLite, PostgreSQL, and MariaDB.

### Legacy path (account has no identity)

When `tier1_hash` is `None`:

Dedup key is `dedup_hash`. Upsert with conflict key `["dedup_hash"]`. `identity_dedup_hash` and `content_hash` are written as `NULL`.

---

## Decision Summary

| Scenario | Layer 1 result | Tier 1 result |
|---|---|---|
| No-identity account — same txn, same connection | Collapses to 1 row | N/A |
| No-identity account — same txn, two connections | 2 rows (separate `dedup_hash`) | N/A |
| No-identity account — same txn, two providers | 2 rows | N/A |
| Has-identity account — same txn, same connection | 1 row (legacy hash still unique) | Collapses to 1 row |
| Has-identity account — same txn, two connections | Would conflict (both write same `dedup_hash` only for same connection) | Collapses to 1 row via `identity_dedup_hash` |
| Has-identity account — same txn, two providers (different `provider_transaction_id`) | 2 rows | Not automatically collapsed (different Tier 1 hashes) |

---

## `is_cross_connection_duplicate` Flag

`Transaction.is_cross_connection_duplicate` (`domain/models/transaction.py`, line 64) is a `Boolean NOT NULL DEFAULT FALSE` column. It is set to `TRUE` by the Phase 5d batch backfill when a row is identified as a cross-connection duplicate of a row already stored under the canonical (oldest) account for the same identity. The live sync engine never sets this flag — going-forward syncs collapse via Tier 1 instead.

Read-time aggregation filters `WHERE is_cross_connection_duplicate = FALSE` to avoid double-counting balances and transaction lists while preserving the historical rows.

---

## Manual Merge → Immediate Collapse

When a user manually merges accounts via `POST /api/v1/identities/merge`, `IdentityMergeService.merge` (`domain/account_identity.py`) unifies the identities. Existing transaction rows still carry their pre-merge `identity_dedup_hash` values (keyed to the old per-account identities); they would only collapse at the next scheduled sync, and manual connections are never auto-synced.

To collapse duplicates immediately, the merge endpoint (`api/identities.py`, line 121) enqueues a `sync_connection` Taskiq task for each distinct `ProviderConnection` under the survivor identity after the commit:

- Success: logged as `merge_post_sync_enqueued`.
- Failure: logged as `merge_post_sync_enqueue_failed`. Enqueue failure is best-effort — it never breaks the `HTTP 200` response.

The triggered sync runs `_sync_transactions` on the Tier 1 path, which folds duplicate transactions at per-transaction granularity via the `identity_dedup_hash` upsert.

---

## Cross-Provider Gap and Supported Recovery

The same physical bank account reached via two different providers that share no strong identifier (IBAN, SCAN, or ABA) and that mint different `provider_transaction_id` values for the same underlying payment is not automatically collapsed. Layer 0 cannot unify the identities (no matching identifier), Tier 1 cannot match the transactions (different provider IDs), and Tier 2 is identity-scoped and carries no unique constraint. This is why each account should be connected through exactly one provider.

When the same account is unavoidably reached two ways, prefer providers that expose a strong identifier so Layer 0 auto-unifies them. If a duplicate does occur, the supported resolution is a user-initiated identity merge via `POST /api/v1/identities/merge`. After commit, the post-merge sync (enqueued as above) runs the Tier 1 path and collapses duplicate transactions at the correct granularity. Unique transactions from both connections are preserved; only true same-physical-transaction duplicates (same `provider_transaction_id` under the unified `identity_id`) are collapsed.

The design principle behind this boundary is stated explicitly in `.plans/cross-connection-account-identity.md` §13.6: suggestions are advisory only — no identity is ever merged without an explicit user action, and the `suggest_merges` scorer in `domain/account_identity.py` (line 1266) hard-gates on `provider_type` equality before evaluating any pair, so cross-provider pairs never appear as automatic merge suggestions.

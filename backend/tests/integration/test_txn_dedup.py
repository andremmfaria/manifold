"""Integration tests for Phase 5 — identity-scoped transaction dedup.

Tests exercise _sync_transactions directly with real DB sessions (SQLite in-memory),
covering:

  TC1: Same txn via two connections under same identity → ONE row (Tier 1 dedup).
  TC2: Two distinct txns (same amount/date, different descriptions) → TWO rows (Tier 2 off).
  TC3: Single-connection account (no identity_id) → legacy dedup path unchanged.
  TC4: Tier 2 disabled by default → two rows inserted when Tier 1 misses
       (different provider_transaction_id, same content).
  TC5: Different identities, same content → NOT collapsed.
  TC6: New columns present and nullable by default.
  TC7: Re-sync after identity assigned — no UNIQUE violation, row count stays 1,
       identity_dedup_hash backfilled.
  TC8: Post-merge re-sync collapses pre-existing duplicate without UNIQUE crash.
"""

from __future__ import annotations

import hashlib
from decimal import Decimal
from unittest.mock import MagicMock
from uuid import uuid4

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from manifold.domain.sync_engine import SyncEngine
from manifold.domain.transaction_fingerprint import compute_tier1_hash
from manifold.models.account import Account
from manifold.models.account_identity import AccountIdentity
from manifold.models.provider_connection import ProviderConnection
from manifold.models.transaction import Transaction
from manifold.models.user import User  # noqa: F401 — used via _make_user return type annotation
from manifold.security.encryption import EncryptionService

# ── helpers ──────────────────────────────────────────────────────────────────

SECRET_KEY = "test-secret-key-for-unit-tests-only-32chars"

# Single shared DEK for all test fixtures; consistent within each test session.
_enc = EncryptionService(SECRET_KEY)
_TEST_DEK = _enc.generate_dek()


def _uuid() -> str:
    return str(uuid4())


def _make_txn_item(
    provider_transaction_id: str,
    amount: Decimal = Decimal("4.50"),
    transaction_date: str = "2024-01-15",
    description: str = "STARBUCKS LONDON",
    currency: str = "GBP",
):
    """Return a minimal transaction DTO that _sync_transactions expects."""
    item = MagicMock()
    item.provider_transaction_id = provider_transaction_id
    item.amount = amount
    item.currency = currency
    item.transaction_type = "debit"
    item.transaction_category = None
    item.description = description
    item.merchant_name = None
    item.merchant_category = None
    item.transaction_date = transaction_date
    item.settled_date = None
    item.running_balance = None
    item.raw_payload = {}
    return item


async def _make_user(session: AsyncSession) -> User:
    from manifold.domain.users import create_user_record

    return await create_user_record(
        username=f"txntest-{_uuid()[:8]}",
        password="pass123",
        role="regular",
        session=session,
        email=f"txntest-{_uuid()[:8]}@example.com",
    )


async def _make_connection(session: AsyncSession, user: User) -> ProviderConnection:
    """Create a ProviderConnection.  Must be called inside a DEK context.

    credentials_encrypted and config are EncryptedJSON — pass plain dicts;
    SQLAlchemy's type processor encrypts them via the current DEK context.
    """
    conn = ProviderConnection(
        id=_uuid(),
        user_id=user.id,
        provider_type="json",
        display_name="Test Bank",
        status="active",
        auth_status="connected",
        credentials_encrypted={},
        config={},
    )
    session.add(conn)
    await session.flush()
    return conn


async def _make_identity(session: AsyncSession, user: User) -> AccountIdentity:
    identity = AccountIdentity(
        id=_uuid(),
        user_id=user.id,
        origin="auto",
    )
    session.add(identity)
    await session.flush()
    return identity


async def _make_account(
    session: AsyncSession,
    user: User,
    connection: ProviderConnection,
    identity: AccountIdentity | None = None,
) -> Account:
    """Create an Account.  Must be called inside a DEK context."""
    account_id = _uuid()
    acct = Account(
        id=account_id,
        user_id=user.id,
        provider_connection_id=connection.id,
        provider_account_id=f"prov-acct-{account_id[:8]}",
        account_type="personal",
        currency="GBP",
        display_name="Test Account",
        is_active=True,
        identity_id=identity.id if identity else None,
    )
    session.add(acct)
    await session.flush()
    return acct


async def _do_sync_transactions(
    session: AsyncSession,
    connection: ProviderConnection,
    account: Account,
    txn_items: list,
) -> int:
    """Run _sync_transactions.  Must be called inside a DEK context."""
    engine = SyncEngine(session=session)
    return await engine._sync_transactions(
        session,
        connection_id=str(connection.id),
        account=account,
        transactions=txn_items,
    )


# ── TC1: Same txn via two connections under same identity → ONE row ──────────


@pytest.mark.asyncio
async def test_same_txn_two_connections_one_identity_produces_one_row(
    db_session: AsyncSession,
) -> None:
    """TC1: Tier 1 dedup — same provider_transaction_id, same identity → no duplicate row."""
    with _enc.user_dek_context(_TEST_DEK):
        user = await _make_user(db_session)
        conn_a = await _make_connection(db_session, user)
        conn_b = await _make_connection(db_session, user)
        identity = await _make_identity(db_session, user)
        account_a = await _make_account(db_session, user, conn_a, identity)
        account_b = await _make_account(db_session, user, conn_b, identity)

        txn_id = "TXN-SHARED-001"
        txn = _make_txn_item(txn_id)

        # Sync via connection A
        inserted_a = await _do_sync_transactions(db_session, conn_a, account_a, [txn])
        assert inserted_a == 1

        # Sync via connection B — same physical transaction, same identity → MUST NOT insert
        inserted_b = await _do_sync_transactions(db_session, conn_b, account_b, [txn])
        assert inserted_b == 0, "Tier 1 dedup: second connection must not produce a new row"

        # Verify exactly ONE transaction row exists with this identity_dedup_hash
        expected_hash = compute_tier1_hash(str(identity.id), txn_id, secret_key=SECRET_KEY)
        result = await db_session.execute(
            select(Transaction).where(Transaction.identity_dedup_hash == expected_hash)
        )
        rows = result.scalars().all()
        assert len(rows) == 1, f"Expected 1 row, found {len(rows)}"


# ── TC2: Two genuinely-distinct transactions → TWO rows ─────────────────────


@pytest.mark.asyncio
async def test_distinct_transactions_same_amount_date_not_collapsed(
    db_session: AsyncSession,
) -> None:
    """TC2: Two distinct txns (same amount/date, different descriptions) → 2 rows.

    Tier 2 is DISABLED by default; they must NOT be collapsed.
    """
    with _enc.user_dek_context(_TEST_DEK):
        user = await _make_user(db_session)
        conn = await _make_connection(db_session, user)
        identity = await _make_identity(db_session, user)
        account = await _make_account(db_session, user, conn, identity)

        # Two genuinely different transactions: same amount/date, different descriptions
        txn_a = _make_txn_item("TXN-A", amount=Decimal("9.99"), description="NETFLIX MONTHLY")
        txn_b = _make_txn_item("TXN-B", amount=Decimal("9.99"), description="SPOTIFY MONTHLY")

        inserted = await _do_sync_transactions(db_session, conn, account, [txn_a, txn_b])
        assert inserted == 2, f"Expected 2 inserted, got {inserted}"

        result = await db_session.execute(
            select(Transaction).where(Transaction.account_id == account.id)
        )
        rows = result.scalars().all()
        assert len(rows) == 2, f"Expected 2 rows, found {len(rows)}"


# ── TC3: Single-connection account (no identity_id) → legacy path ───────────


@pytest.mark.asyncio
async def test_single_connection_no_identity_uses_legacy_dedup(
    db_session: AsyncSession,
) -> None:
    """TC3: Account without identity_id falls back to MD5(connection_id:txn_id) dedup.

    Existing behavior must be preserved unchanged.
    """
    with _enc.user_dek_context(_TEST_DEK):
        user = await _make_user(db_session)
        conn = await _make_connection(db_session, user)
        # No identity — simulates an unresolved account
        account = await _make_account(db_session, user, conn, identity=None)
        assert account.identity_id is None

        txn = _make_txn_item("TXN-LEGACY-001")

        # First sync → insert
        inserted_1 = await _do_sync_transactions(db_session, conn, account, [txn])
        assert inserted_1 == 1

        # Second sync → same connection, same txn → no duplicate
        inserted_2 = await _do_sync_transactions(db_session, conn, account, [txn])
        assert inserted_2 == 0

        result = await db_session.execute(
            select(Transaction).where(Transaction.account_id == account.id)
        )
        rows = result.scalars().all()
        assert len(rows) == 1

        # identity_dedup_hash must be null (legacy path)
        assert rows[0].identity_dedup_hash is None

        # Legacy dedup_hash must be set — MD5 hex is 32 chars
        assert rows[0].dedup_hash is not None
        assert len(rows[0].dedup_hash) == 32


# ── TC4: Tier 2 disabled — different provider ids, same content → 2 rows ────


@pytest.mark.asyncio
async def test_tier2_disabled_different_txn_ids_same_content_inserts_two_rows(
    db_session: AsyncSession,
) -> None:
    """TC4: Tier 2 DISABLED by default.

    Two transactions from the same identity with DIFFERENT provider_transaction_ids
    but SAME amount/date/description should produce TWO rows (not collapsed), because
    Tier 2 (content-hash fallback) is off by default.  The content_hash column is
    populated for future use but not used as a dedup key.
    """
    with _enc.user_dek_context(_TEST_DEK):
        user = await _make_user(db_session)
        conn_a = await _make_connection(db_session, user)
        conn_b = await _make_connection(db_session, user)
        identity = await _make_identity(db_session, user)
        account_a = await _make_account(db_session, user, conn_a, identity)
        account_b = await _make_account(db_session, user, conn_b, identity)

        # Same content, DIFFERENT provider_transaction_id
        txn_a = _make_txn_item(
            "TXN-CONN-A-001", amount=Decimal("4.50"), description="STARBUCKS LONDON"
        )
        txn_b = _make_txn_item(
            "TXN-CONN-B-999",  # different id — the Tier 2 reconnection scenario
            amount=Decimal("4.50"),
            description="STARBUCKS LONDON",
        )

        inserted_a = await _do_sync_transactions(db_session, conn_a, account_a, [txn_a])
        assert inserted_a == 1

        # Tier 2 is disabled — different provider_transaction_id → Tier 1 misses → new row
        inserted_b = await _do_sync_transactions(db_session, conn_b, account_b, [txn_b])
        assert inserted_b == 1, (
            "Tier 2 must be DISABLED by default: different provider ids must produce separate rows"
        )

        # Both rows exist
        result_a = await db_session.execute(
            select(Transaction).where(Transaction.account_id == account_a.id)
        )
        result_b = await db_session.execute(
            select(Transaction).where(Transaction.account_id == account_b.id)
        )
        rows_a = result_a.scalars().all()
        rows_b = result_b.scalars().all()
        assert len(rows_a) == 1
        assert len(rows_b) == 1

        # content_hash IS populated (for future opt-in) even though it wasn't used for dedup
        assert rows_a[0].content_hash is not None
        assert rows_b[0].content_hash is not None
        # The two content hashes should match (same content, same identity)
        assert rows_a[0].content_hash == rows_b[0].content_hash, (
            "content_hash values should match for same content even though Tier 2 is off"
        )


# ── TC5: Different identities, same content → NOT collapsed ──────────────────


@pytest.mark.asyncio
async def test_different_identities_same_content_not_collapsed(
    db_session: AsyncSession,
) -> None:
    """TC5: identity_id boundary — same txn content under two different identities
    must produce two separate rows (cross-identity dedup is never done)."""
    with _enc.user_dek_context(_TEST_DEK):
        user = await _make_user(db_session)
        conn_a = await _make_connection(db_session, user)
        conn_b = await _make_connection(db_session, user)
        identity_a = await _make_identity(db_session, user)
        identity_b = await _make_identity(db_session, user)
        account_a = await _make_account(db_session, user, conn_a, identity_a)
        account_b = await _make_account(db_session, user, conn_b, identity_b)

        txn = _make_txn_item("TXN-SAME-001")

        inserted_a = await _do_sync_transactions(db_session, conn_a, account_a, [txn])
        inserted_b = await _do_sync_transactions(db_session, conn_b, account_b, [txn])

        assert inserted_a == 1
        assert inserted_b == 1, "Different identities must NEVER be collapsed by dedup"

        # identity_dedup_hash must differ (different identity_id in preimage)
        result_a = await db_session.execute(
            select(Transaction).where(Transaction.account_id == account_a.id)
        )
        result_b = await db_session.execute(
            select(Transaction).where(Transaction.account_id == account_b.id)
        )
        row_a = result_a.scalar_one()
        row_b = result_b.scalar_one()
        assert row_a.identity_dedup_hash != row_b.identity_dedup_hash


# ── TC6: Migration round-trip — new columns present + nullable ───────────────


@pytest.mark.asyncio
async def test_new_columns_present_and_nullable_by_default(
    db_session: AsyncSession,
) -> None:
    """TC6: After migration, new columns exist with correct defaults."""
    with _enc.user_dek_context(_TEST_DEK):
        user = await _make_user(db_session)
        conn = await _make_connection(db_session, user)
        account = await _make_account(db_session, user, conn)
        txn = _make_txn_item("TXN-COLS-001")

        await _do_sync_transactions(db_session, conn, account, [txn])

        result = await db_session.execute(
            select(Transaction).where(Transaction.account_id == account.id)
        )
        row = result.scalar_one()

        # No identity → legacy path → identity_dedup_hash and content_hash are null
        assert row.identity_dedup_hash is None
        assert row.content_hash is None
        # is_cross_connection_duplicate defaults to False
        assert row.is_cross_connection_duplicate is False


# ── TC7: Re-sync after identity assigned — no crash, one row, hash backfilled ─


@pytest.mark.asyncio
async def test_resync_after_identity_assigned_backfills_hash_no_duplicate(
    db_session: AsyncSession,
) -> None:
    """TC7: Regression — UNIQUE constraint violation when re-syncing a transaction
    whose account gains an identity_id after the first sync.

    Trigger scenario:
      1. Sync txn-0001 with NO identity → stored via legacy path (identity_dedup_hash NULL).
      2. Account is assigned an identity_id (simulating backfill-identities / merge).
      3. Re-sync txn-0001 → Tier 1 path now runs but the identity_dedup_hash lookup
         misses (existing row has NULL).  Without the fix this raises
         sqlite3.IntegrityError: UNIQUE constraint failed:
         transactions.account_id, transactions.provider_transaction_id.

    Expected post-fix behaviour:
      - No exception raised.
      - Exactly ONE transaction row for this account.
      - identity_dedup_hash is now populated on that row.
    """
    with _enc.user_dek_context(_TEST_DEK):
        user = await _make_user(db_session)
        conn = await _make_connection(db_session, user)

        # Step 1: account has NO identity — legacy path.
        account = await _make_account(db_session, user, conn, identity=None)
        assert account.identity_id is None

        txn = _make_txn_item("TXN-BACKFILL-0001")
        inserted_1 = await _do_sync_transactions(db_session, conn, account, [txn])
        assert inserted_1 == 1

        # Confirm legacy row has no identity_dedup_hash.
        result = await db_session.execute(
            select(Transaction).where(Transaction.account_id == account.id)
        )
        legacy_row = result.scalar_one()
        assert legacy_row.identity_dedup_hash is None

        # Step 2: assign identity_id to the account (simulating backfill-identities).
        identity = await _make_identity(db_session, user)
        account.identity_id = identity.id
        await db_session.flush()

        # Step 3: re-sync the same transaction — must NOT raise, must NOT insert a duplicate.
        inserted_2 = await _do_sync_transactions(db_session, conn, account, [txn])
        assert inserted_2 == 0, "Re-sync of existing row must not count as a new insert"

        # Exactly ONE row remains.
        result2 = await db_session.execute(
            select(Transaction).where(Transaction.account_id == account.id)
        )
        rows = result2.scalars().all()
        assert len(rows) == 1, f"Expected 1 row after re-sync, got {len(rows)}"

        # identity_dedup_hash must now be populated (backfilled by the re-sync).
        expected_hash = compute_tier1_hash(
            str(identity.id), "TXN-BACKFILL-0001", secret_key=SECRET_KEY
        )
        assert rows[0].identity_dedup_hash == expected_hash, (
            "identity_dedup_hash must be backfilled on the existing row after re-sync"
        )


# ── TC8: Post-merge re-sync collapses pre-existing duplicate — no crash ───────


@pytest.mark.asyncio
async def test_post_merge_resync_collapses_preexisting_duplicate_no_crash(
    db_session: AsyncSession,
) -> None:
    """TC8: Regression — UNIQUE violation on uq_transactions_dedup_hash when re-syncing
    connection B after merging identity Y into identity X, when both connections had
    already synced the same physical transaction under their separate identities.

    Repro:
      1. Two connections (A, B) to the same physical account, each synced under
         separate identities X and Y while unmerged:
           row1: dedup_hash=MD5(connA:T), identity_dedup_hash=HMAC(X:T), account=acctA
           row2: dedup_hash=MD5(connB:T), identity_dedup_hash=HMAC(Y:T), account=acctB
      2. User merges Y into X: acctB.identity_id → X.
      3. Re-sync connection B: Tier 1 path computes HMAC(X:T), finds row1 (survivor),
         and attempts to write dedup_hash=MD5(connB:T) onto row1 — but row2 already
         holds MD5(connB:T) → flush → UNIQUE violation on uq_transactions_dedup_hash.

    Expected post-fix behaviour:
      - No exception raised.
      - The stale row2 is deleted (collapsed to survivor row1).
      - Exactly ONE Transaction row survives for transaction T under identity X.
      - The surviving row has identity_dedup_hash == HMAC(X:T).
      - Second re-sync is a no-op (idempotent).
    """
    with _enc.user_dek_context(_TEST_DEK):
        user = await _make_user(db_session)
        conn_a = await _make_connection(db_session, user)
        conn_b = await _make_connection(db_session, user)

        # Two separate identities — the pre-merge state.
        identity_x = await _make_identity(db_session, user)
        identity_y = await _make_identity(db_session, user)
        account_a = await _make_account(db_session, user, conn_a, identity_x)
        account_b = await _make_account(db_session, user, conn_b, identity_y)

        shared_txn_id = "TXN-POSTMERGE-CRASH-001"

        # Compute the hashes exactly as _sync_transactions would have produced them
        # during the original syncs under separate identities.
        legacy_hash_a = hashlib.md5(
            f"{conn_a.id}:{shared_txn_id}".encode(), usedforsecurity=False
        ).hexdigest()
        legacy_hash_b = hashlib.md5(
            f"{conn_b.id}:{shared_txn_id}".encode(), usedforsecurity=False
        ).hexdigest()
        tier1_hash_x = compute_tier1_hash(str(identity_x.id), shared_txn_id, secret_key=SECRET_KEY)
        tier1_hash_y = compute_tier1_hash(str(identity_y.id), shared_txn_id, secret_key=SECRET_KEY)

        # Seed row1 — as produced by syncing connA under identity X.
        row1 = Transaction(
            id=_uuid(),
            account_id=account_a.id,
            provider_transaction_id=shared_txn_id,
            status="booked",
            amount=Decimal("25.00"),
            currency="GBP",
            transaction_type="debit",
            description="DUPLICATE MERCHANT",
            transaction_date="2024-03-01",
            dedup_hash=legacy_hash_a,
            identity_dedup_hash=tier1_hash_x,
        )
        # Seed row2 — as produced by syncing connB under identity Y (separate identity).
        row2 = Transaction(
            id=_uuid(),
            account_id=account_b.id,
            provider_transaction_id=shared_txn_id,
            status="booked",
            amount=Decimal("25.00"),
            currency="GBP",
            transaction_type="debit",
            description="DUPLICATE MERCHANT",
            transaction_date="2024-03-01",
            dedup_hash=legacy_hash_b,
            identity_dedup_hash=tier1_hash_y,
        )
        db_session.add_all([row1, row2])
        await db_session.flush()

        row1_id = row1.id
        row2_id = row2.id

        # Simulate merge: Y → X (re-point acctB to identity_x).
        account_b.identity_id = identity_x.id
        await db_session.flush()

        # Re-sync connection B — this is the crash path before the fix.
        txn_item = _make_txn_item(
            shared_txn_id, amount=Decimal("25.00"), description="DUPLICATE MERCHANT"
        )
        inserted = await _do_sync_transactions(db_session, conn_b, account_b, [txn_item])

        # No crash. insert count is 0 (Tier 1 hit on survivor row1).
        assert inserted == 0, "Post-merge re-sync must not count as a new insert"

        await db_session.flush()

        # Exactly ONE row survives under HMAC(X:T).
        result = await db_session.execute(
            select(Transaction).where(Transaction.identity_dedup_hash == tier1_hash_x)
        )
        rows = result.scalars().all()
        assert len(rows) == 1, (
            f"Expected exactly 1 row after post-merge collapse, found {len(rows)}"
        )

        # The stale row2 must be gone.
        stale_check = await db_session.execute(select(Transaction).where(Transaction.id == row2_id))
        assert stale_check.scalar_one_or_none() is None, "Stale row2 must be deleted (collapsed)"

        # The survivor is the original row1.
        surviving_id = rows[0].id
        assert surviving_id == row1_id, "Survivor must be the original row1 (connA)"
        assert rows[0].identity_dedup_hash == tier1_hash_x

        # Idempotency: second re-sync is a no-op — no crash, no new rows.
        inserted_2 = await _do_sync_transactions(db_session, conn_b, account_b, [txn_item])
        assert inserted_2 == 0, "Second re-sync must be idempotent"

        result2 = await db_session.execute(
            select(Transaction).where(Transaction.identity_dedup_hash == tier1_hash_x)
        )
        assert len(result2.scalars().all()) == 1, "Row count must stay 1 after idempotent re-sync"


# ── Move B helpers ────────────────────────────────────────────────────────────
#
# These tests exercise the transaction-overlap signal in suggest_merges (Move B).
# Transactions are seeded directly (not via _sync_transactions) so we can
# control exact field values without provider machinery.
#
# All encrypted fields (amount, transaction_date, description) are written and
# read inside _enc.user_dek_context(_TEST_DEK), so the type processors
# encrypt/decrypt correctly.
#
# Accounts are given identical display_name / account_type / currency so the
# base (non-overlap) score is already 1.0 — the tests then assert whether
# overlap reasons are present or absent, independent of the threshold.


from manifold.domain.account_identity import (  # noqa: E402 — after helpers
    MIN_OVERLAP_ELIGIBLE_TXN_COUNT,
    OVERLAP_STRONG_THRESHOLD,
    OVERLAP_WEAK_THRESHOLD,
    _write_assertion,
    suggest_merges,
)


def _txn_dedup_hash(connection_id: str, ptxn_id: str) -> str:
    """Reproduce the legacy dedup_hash used by _sync_transactions."""
    return hashlib.md5(
        f"{connection_id}:{ptxn_id}".encode(), usedforsecurity=False
    ).hexdigest()


async def _seed_transaction(
    session,
    account: Account,
    connection: ProviderConnection,
    ptxn_id: str,
    amount: Decimal | None = Decimal("10.00"),
    transaction_date: str | None = "2024-01-01",
    description: str | None = "TESCO SUPERSTORE",
) -> Transaction:
    """Seed a single Transaction row directly (no sync engine).

    Must be called inside a DEK context so EncryptedDecimal / EncryptedText
    type processors can encrypt the values on flush.
    """
    txn = Transaction(
        id=_uuid(),
        account_id=account.id,
        provider_transaction_id=ptxn_id,
        status="booked",
        amount=amount,
        currency="GBP",
        transaction_type="debit",
        description=description,
        transaction_date=transaction_date,
        dedup_hash=_txn_dedup_hash(str(connection.id), ptxn_id),
    )
    session.add(txn)
    await session.flush()
    return txn


async def _seed_transactions_batch(
    session,
    account: Account,
    connection: ProviderConnection,
    txn_specs: list[tuple],  # each: (ptxn_id, amount, date, description)
) -> list[Transaction]:
    """Seed multiple transactions from a list of specs."""
    result = []
    for ptxn_id, amount, date, desc in txn_specs:
        txn = await _seed_transaction(
            session, account, connection, ptxn_id,
            amount=amount, transaction_date=date, description=desc,
        )
        result.append(txn)
    return result


def _make_txn_specs(
    prefix: str,
    count: int,
    shared_prefix: str = "SHARED",
    shared_count: int = 0,
    shared_date: str = "2024-01-",
    shared_base: int = 1,
) -> list[tuple]:
    """Generate transaction specs for an account.

    The first `shared_count` specs use amounts/dates/descriptions matching
    any other account that uses the same shared_prefix + index.  The remaining
    (count - shared_count) are unique to this account.
    """
    specs = []
    for i in range(1, shared_count + 1):
        day = str(shared_base + i - 1).zfill(2)
        if int(day) > 28:
            day = "28"
        specs.append((
            f"{prefix}-shared-{i:03d}",
            Decimal(f"{10 + i}.00"),
            f"2024-01-{day}",
            f"{shared_prefix} MERCHANT {i:03d}",
        ))
    for i in range(1, count - shared_count + 1):
        specs.append((
            f"{prefix}-unique-{i:03d}",
            Decimal(f"{100 + i}.00"),
            f"2024-02-{str(i).zfill(2)}",
            f"{prefix} UNIQUE MERCHANT {i:03d}",
        ))
    return specs


# ── TC-B1: high overlap → high_txn_overlap in reasons ────────────────────────


@pytest.mark.asyncio
async def test_overlap_high_ratio_triggers_high_signal(db_session: AsyncSession) -> None:
    """TC-B1: 15 txns each, 12 matching tuples (ratio 12/15=0.8) → high_txn_overlap."""
    with _enc.user_dek_context(_TEST_DEK):
        user = await _make_user(db_session)
        conn_a = await _make_connection(db_session, user)
        conn_b = await _make_connection(db_session, user)
        identity_a = await _make_identity(db_session, user)
        identity_b = await _make_identity(db_session, user)
        acct_a = await _make_account(db_session, user, conn_a, identity_a)
        acct_b = await _make_account(db_session, user, conn_b, identity_b)

        # 12 shared tuples + 3 unique each = 15 total per account.
        shared_specs = [
            (f"shared-{i:03d}", Decimal(f"{10 + i}.00"), f"2024-01-{str(i).zfill(2)}", f"TESCO STORE {i:03d}")  # noqa: E501
            for i in range(1, 13)
        ]
        unique_a = [
            (f"a-uniq-{i}", Decimal(f"{200 + i}.00"), f"2024-03-{str(i).zfill(2)}", f"AMZN {i}")
            for i in range(1, 4)
        ]
        unique_b = [
            (f"b-u{i}", Decimal(f"{300 + i}.00"), f"2024-03-{str(i + 10).zfill(2)}", f"EBAY {i}")
            for i in range(1, 4)
        ]

        # Seed shared txns on both accounts (same amount/date/description → same eligible tuple).
        for spec in shared_specs:
            ptxn_a = f"a-{spec[0]}"
            ptxn_b = f"b-{spec[0]}"
            await _seed_transaction(db_session, acct_a, conn_a, ptxn_a, spec[1], spec[2], spec[3])
            await _seed_transaction(db_session, acct_b, conn_b, ptxn_b, spec[1], spec[2], spec[3])

        # Seed unique txns.
        for ptxn_id, amount, date, desc in unique_a:
            await _seed_transaction(db_session, acct_a, conn_a, ptxn_id, amount, date, desc)
        for ptxn_id, amount, date, desc in unique_b:
            await _seed_transaction(db_session, acct_b, conn_b, ptxn_id, amount, date, desc)

        suggestions = await suggest_merges(db_session, str(user.id))

    a_id = min(str(acct_a.id), str(acct_b.id))
    b_id = max(str(acct_a.id), str(acct_b.id))
    pair = next(
        (s for s in suggestions if s["account_a_id"] == a_id and s["account_b_id"] == b_id),
        None,
    )

    assert pair is not None, "High-overlap pair must appear in suggestions"
    assert any("high_txn_overlap" in r for r in pair["reasons"]), (
        f"Expected high_txn_overlap in reasons, got: {pair['reasons']}"
    )
    assert pair["score"] <= 1.0, "Score must be capped at 1.0"


# ── TC-B2: low txn count → overlap signal suppressed ─────────────────────────


@pytest.mark.asyncio
async def test_overlap_low_count_suppresses_signal(db_session: AsyncSession) -> None:
    """TC-B2: 8 txns each (below MIN_OVERLAP_ELIGIBLE_TXN_COUNT=10) → no overlap reason."""
    assert MIN_OVERLAP_ELIGIBLE_TXN_COUNT == 10, "Guard: constant must be 10 for this test"

    with _enc.user_dek_context(_TEST_DEK):
        user = await _make_user(db_session)
        conn_a = await _make_connection(db_session, user)
        conn_b = await _make_connection(db_session, user)
        identity_a = await _make_identity(db_session, user)
        identity_b = await _make_identity(db_session, user)
        acct_a = await _make_account(db_session, user, conn_a, identity_a)
        acct_b = await _make_account(db_session, user, conn_b, identity_b)

        # 8 matching txns each — below the floor.
        for i in range(1, 9):
            await _seed_transaction(
                db_session, acct_a, conn_a, f"a-low-{i:03d}",
                Decimal(f"{10 + i}.00"), f"2024-01-{str(i).zfill(2)}", f"WAITROSE STORE {i:03d}",
            )
            await _seed_transaction(
                db_session, acct_b, conn_b, f"b-low-{i:03d}",
                Decimal(f"{10 + i}.00"), f"2024-01-{str(i).zfill(2)}", f"WAITROSE STORE {i:03d}",
            )

        suggestions = await suggest_merges(db_session, str(user.id))

    a_id = min(str(acct_a.id), str(acct_b.id))
    b_id = max(str(acct_a.id), str(acct_b.id))
    pair = next(
        (s for s in suggestions if s["account_a_id"] == a_id and s["account_b_id"] == b_id),
        None,
    )

    # Pair may appear (base score from name/type/currency) but must have no overlap signal.
    if pair is not None:
        assert not any("overlap" in r for r in pair["reasons"]), (
            f"Overlap signal must not fire below floor, got reasons: {pair['reasons']}"
        )


# ── TC-B3: low ratio → no signal ──────────────────────────────────────────────


@pytest.mark.asyncio
async def test_overlap_low_ratio_no_signal(db_session: AsyncSession) -> None:
    """TC-B3: 15 txns each, 3 matching (ratio 0.2 < OVERLAP_WEAK_THRESHOLD) → no overlap."""
    assert OVERLAP_WEAK_THRESHOLD == 0.4, "Guard: constant must be 0.4"

    with _enc.user_dek_context(_TEST_DEK):
        user = await _make_user(db_session)
        conn_a = await _make_connection(db_session, user)
        conn_b = await _make_connection(db_session, user)
        identity_a = await _make_identity(db_session, user)
        identity_b = await _make_identity(db_session, user)
        acct_a = await _make_account(db_session, user, conn_a, identity_a)
        acct_b = await _make_account(db_session, user, conn_b, identity_b)

        # 3 shared + 12 unique each = 15 total; ratio = 3/15 = 0.2.
        for i in range(1, 4):
            await _seed_transaction(
                db_session, acct_a, conn_a, f"a-shared-{i:03d}",
                Decimal(f"{50 + i}.00"), f"2024-01-{str(i).zfill(2)}", f"SHARED COFFEE {i:03d}",
            )
            await _seed_transaction(
                db_session, acct_b, conn_b, f"b-shared-{i:03d}",
                Decimal(f"{50 + i}.00"), f"2024-01-{str(i).zfill(2)}", f"SHARED COFFEE {i:03d}",
            )
        for i in range(1, 13):
            await _seed_transaction(
                db_session, acct_a, conn_a, f"a-uniq-{i:03d}",
                Decimal(f"{100 + i}.00"), f"2024-02-{str(i).zfill(2)}", f"ACCT A UNIQUE {i:03d}",
            )
            await _seed_transaction(
                db_session, acct_b, conn_b, f"b-uniq-{i:03d}",
                Decimal(f"{200 + i}.00"), f"2024-03-{str(i).zfill(2)}", f"ACCT B ONLY SHOP {i:03d}",
            )

        suggestions = await suggest_merges(db_session, str(user.id))

    a_id = min(str(acct_a.id), str(acct_b.id))
    b_id = max(str(acct_a.id), str(acct_b.id))
    pair = next(
        (s for s in suggestions if s["account_a_id"] == a_id and s["account_b_id"] == b_id),
        None,
    )

    if pair is not None:
        assert not any("overlap" in r for r in pair["reasons"]), (
            f"Low-ratio overlap must produce no signal, got reasons: {pair['reasons']}"
        )


# ── TC-B4: moderate ratio → moderate_txn_overlap ─────────────────────────────


@pytest.mark.asyncio
async def test_overlap_moderate_ratio_triggers_moderate_signal(db_session: AsyncSession) -> None:
    """TC-B4: 15 txns each, 8 matching tuples (ratio ~0.53) → moderate_txn_overlap."""
    assert OVERLAP_WEAK_THRESHOLD == 0.4
    assert OVERLAP_STRONG_THRESHOLD == 0.7

    with _enc.user_dek_context(_TEST_DEK):
        user = await _make_user(db_session)
        conn_a = await _make_connection(db_session, user)
        conn_b = await _make_connection(db_session, user)
        identity_a = await _make_identity(db_session, user)
        identity_b = await _make_identity(db_session, user)
        acct_a = await _make_account(db_session, user, conn_a, identity_a)
        acct_b = await _make_account(db_session, user, conn_b, identity_b)

        # 8 shared + 7 unique each = 15 total; ratio = 8/15 ≈ 0.533.
        for i in range(1, 9):
            await _seed_transaction(
                db_session, acct_a, conn_a, f"a-mod-shared-{i:03d}",
                Decimal(f"{20 + i}.00"), f"2024-01-{str(i).zfill(2)}", f"MODERATE MERCHANT {i:03d}",
            )
            await _seed_transaction(
                db_session, acct_b, conn_b, f"b-mod-shared-{i:03d}",
                Decimal(f"{20 + i}.00"), f"2024-01-{str(i).zfill(2)}", f"MODERATE MERCHANT {i:03d}",
            )
        for i in range(1, 8):
            await _seed_transaction(
                db_session, acct_a, conn_a, f"a-mod-uniq-{i:03d}",
                Decimal(f"{150 + i}.00"), f"2024-04-{str(i).zfill(2)}", f"A MOD UNIQUE {i:03d}",
            )
            await _seed_transaction(
                db_session, acct_b, conn_b, f"b-mod-uniq-{i:03d}",
                Decimal(f"{250 + i}.00"), f"2024-05-{str(i).zfill(2)}", f"B MOD UNIQUE {i:03d}",
            )

        suggestions = await suggest_merges(db_session, str(user.id))

    a_id = min(str(acct_a.id), str(acct_b.id))
    b_id = max(str(acct_a.id), str(acct_b.id))
    pair = next(
        (s for s in suggestions if s["account_a_id"] == a_id and s["account_b_id"] == b_id),
        None,
    )

    assert pair is not None, "Pair must appear in suggestions (base score already 1.0)"
    assert any("moderate_txn_overlap" in r for r in pair["reasons"]), (
        f"Expected moderate_txn_overlap in reasons, got: {pair['reasons']}"
    )
    assert not any("high_txn_overlap" in r for r in pair["reasons"]), (
        "Ratio ~0.53 must not trigger high_txn_overlap"
    )
    # Score contribution: OVERLAP_WEIGHT * 0.5 = 0.2
    assert pair["score"] <= 1.0


# ── TC-B5: same identity → pair absent ───────────────────────────────────────


@pytest.mark.asyncio
async def test_overlap_same_identity_pair_not_suggested(db_session: AsyncSession) -> None:
    """TC-B5: two accounts under the same identity_id → pair skipped by existing guard."""
    with _enc.user_dek_context(_TEST_DEK):
        user = await _make_user(db_session)
        conn_a = await _make_connection(db_session, user)
        conn_b = await _make_connection(db_session, user)
        identity = await _make_identity(db_session, user)
        acct_a = await _make_account(db_session, user, conn_a, identity)
        acct_b = await _make_account(db_session, user, conn_b, identity)

        # 15 fully-matching transactions on each account.
        for i in range(1, 16):
            await _seed_transaction(
                db_session, acct_a, conn_a, f"same-iid-a-{i:03d}",
                Decimal(f"{5 + i}.00"), f"2024-01-{str(i).zfill(2)}", f"SAME IDENTITY SHOP {i:03d}",
            )
            await _seed_transaction(
                db_session, acct_b, conn_b, f"same-iid-b-{i:03d}",
                Decimal(f"{5 + i}.00"), f"2024-01-{str(i).zfill(2)}", f"SAME IDENTITY SHOP {i:03d}",
            )

        suggestions = await suggest_merges(db_session, str(user.id))

    a_id = min(str(acct_a.id), str(acct_b.id))
    b_id = max(str(acct_a.id), str(acct_b.id))
    pair = next(
        (s for s in suggestions if s["account_a_id"] == a_id and s["account_b_id"] == b_id),
        None,
    )
    assert pair is None, "Pair sharing an identity must never appear in suggestions"


# ── TC-B6: do_not_merge pair absent even with high overlap ────────────────────


@pytest.mark.asyncio
async def test_overlap_do_not_merge_suppresses_suggestion(db_session: AsyncSession) -> None:
    """TC-B6: high overlap pair with a do_not_merge assertion → absent from results."""
    with _enc.user_dek_context(_TEST_DEK):
        user = await _make_user(db_session)
        conn_a = await _make_connection(db_session, user)
        conn_b = await _make_connection(db_session, user)
        identity_a = await _make_identity(db_session, user)
        identity_b = await _make_identity(db_session, user)
        acct_a = await _make_account(db_session, user, conn_a, identity_a)
        acct_b = await _make_account(db_session, user, conn_b, identity_b)

        # 15 fully-matching transactions each → high overlap.
        for i in range(1, 16):
            await _seed_transaction(
                db_session, acct_a, conn_a, f"dnm-a-{i:03d}",
                Decimal(f"{30 + i}.00"), f"2024-01-{str(i).zfill(2)}", f"DNM MERCHANT {i:03d}",
            )
            await _seed_transaction(
                db_session, acct_b, conn_b, f"dnm-b-{i:03d}",
                Decimal(f"{30 + i}.00"), f"2024-01-{str(i).zfill(2)}", f"DNM MERCHANT {i:03d}",
            )

        # Write the do_not_merge assertion before calling suggest_merges.
        await _write_assertion(
            db_session, str(user.id), "do_not_merge", str(acct_a.id), str(acct_b.id)
        )
        await db_session.flush()

        suggestions = await suggest_merges(db_session, str(user.id))

    a_id = min(str(acct_a.id), str(acct_b.id))
    b_id = max(str(acct_a.id), str(acct_b.id))
    pair = next(
        (s for s in suggestions if s["account_a_id"] == a_id and s["account_b_id"] == b_id),
        None,
    )
    assert pair is None, "do_not_merge pair must never appear even with high overlap"


# ── TC-B7: null tuple fields not counted as eligible ─────────────────────────


@pytest.mark.asyncio
async def test_overlap_null_fields_not_eligible(db_session: AsyncSession) -> None:
    """TC-B7: 15 txns each but 10 have NULL amount or date → only 5 eligible → below floor."""
    assert MIN_OVERLAP_ELIGIBLE_TXN_COUNT == 10

    with _enc.user_dek_context(_TEST_DEK):
        user = await _make_user(db_session)
        conn_a = await _make_connection(db_session, user)
        conn_b = await _make_connection(db_session, user)
        identity_a = await _make_identity(db_session, user)
        identity_b = await _make_identity(db_session, user)
        acct_a = await _make_account(db_session, user, conn_a, identity_a)
        acct_b = await _make_account(db_session, user, conn_b, identity_b)

        # 5 eligible (all fields present) + 10 ineligible (amount=None) = 15 each.
        for i in range(1, 6):
            await _seed_transaction(
                db_session, acct_a, conn_a, f"null-a-eligible-{i:03d}",
                Decimal(f"{40 + i}.00"), f"2024-01-{str(i).zfill(2)}", f"ELIGIBLE SHOP {i:03d}",
            )
            await _seed_transaction(
                db_session, acct_b, conn_b, f"null-b-eligible-{i:03d}",
                Decimal(f"{40 + i}.00"), f"2024-01-{str(i).zfill(2)}", f"ELIGIBLE SHOP {i:03d}",
            )
        for i in range(1, 11):
            # amount=None → ineligible tuple (not counted in eligible set).
            await _seed_transaction(
                db_session, acct_a, conn_a, f"null-a-inelig-{i:03d}",
                None, f"2024-02-{str(i).zfill(2)}", f"INELIGIBLE NULL AMT {i:03d}",
            )
            await _seed_transaction(
                db_session, acct_b, conn_b, f"null-b-inelig-{i:03d}",
                None, f"2024-02-{str(i).zfill(2)}", f"INELIGIBLE NULL AMT {i:03d}",
            )

        suggestions = await suggest_merges(db_session, str(user.id))

    a_id = min(str(acct_a.id), str(acct_b.id))
    b_id = max(str(acct_a.id), str(acct_b.id))
    pair = next(
        (s for s in suggestions if s["account_a_id"] == a_id and s["account_b_id"] == b_id),
        None,
    )

    # Only 5 eligible per account < MIN_OVERLAP_ELIGIBLE_TXN_COUNT=10.
    # Pair may or may not appear (base score still 1.0), but must have no overlap signal.
    if pair is not None:
        assert not any("overlap" in r for r in pair["reasons"]), (
            f"NULL-field rows must not count as eligible; no overlap signal expected. "
            f"Got reasons: {pair['reasons']}"
        )

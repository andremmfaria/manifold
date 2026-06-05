from __future__ import annotations

from datetime import UTC, datetime, timedelta
from decimal import Decimal
from unittest.mock import AsyncMock, patch

import pytest
from sqlalchemy import select

from manifold.models.account import Account
from manifold.models.account_identity import AccountIdentity
from manifold.models.account_identity_assertion import AccountIdentityAssertion
from manifold.models.alarm import AlarmAccountAssignment, AlarmDefinition
from manifold.models.balance import Balance
from manifold.models.card import Card
from manifold.models.direct_debit import DirectDebit
from manifold.models.event import Event
from manifold.models.oauth_state import OAuthState
from manifold.models.pending_transaction import PendingTransaction
from manifold.models.provider_connection import ProviderConnection
from manifold.models.recurrence_profile import RecurrenceProfile
from manifold.models.standing_order import StandingOrder
from manifold.models.sync_run import SyncRun
from manifold.models.transaction import Transaction
from manifold.security.encryption import EncryptionService


async def _login(client, username: str, password: str):
    return await client.post(
        "/api/v1/auth/login",
        json={"username": username, "password": password},
    )


async def _build_connection_with_data(db_session, user):
    """Create a connection with an account, transaction, balance, card, sync_run,
    and alarm account assignment.  Returns (connection, account, ...) for assertions."""
    enc = EncryptionService()
    dek = enc.decrypt_dek(user.encrypted_dek)
    with enc.user_dek_context(dek):
        connection = ProviderConnection(
            user_id=str(user.id),
            provider_type="test-provider",
            display_name="Test connection",
            status="active",
            auth_status="connected",
        )
        db_session.add(connection)
        await db_session.flush()

        account = Account(
            user_id=str(user.id),
            provider_connection_id=str(connection.id),
            provider_account_id="prov-acc-delete-1",
            account_type="current",
            currency="GBP",
            display_name="Delete account",
            is_active=True,
            raw_payload={"source": "test"},
        )
        db_session.add(account)
        await db_session.flush()

        # Card linked to account AND connection.
        card = Card(
            provider_connection_id=str(connection.id),
            account_id=str(account.id),
            provider_card_id="prov-card-1",
            display_name="Test card",
        )
        db_session.add(card)
        await db_session.flush()

        # Transaction linked to account (and card).
        txn = Transaction(
            account_id=str(account.id),
            card_id=str(card.id),
            provider_transaction_id="ptxn-1",
            status="settled",
            dedup_hash="hash-delete-1",
        )
        db_session.add(txn)

        # Pending transaction.
        pending = PendingTransaction(
            account_id=str(account.id),
            provider_transaction_id="pending-1",
            amount=Decimal("9.99"),
            currency="GBP",
        )
        db_session.add(pending)

        # Balance linked to account.
        balance = Balance(
            account_id=str(account.id),
            available=Decimal("100.00"),
            current=Decimal("100.00"),
            currency="GBP",
        )
        db_session.add(balance)

        # Balance linked to card.
        card_balance = Balance(
            card_id=str(card.id),
            available=Decimal("500.00"),
            current=Decimal("500.00"),
            currency="GBP",
        )
        db_session.add(card_balance)

        # DirectDebit.
        direct_debit = DirectDebit(
            account_id=str(account.id),
            provider_mandate_id="mandate-1",
            name="Netflix",
        )
        db_session.add(direct_debit)

        # StandingOrder.
        standing_order = StandingOrder(
            account_id=str(account.id),
            provider_standing_order_id="so-1",
            reference="Rent",
        )
        db_session.add(standing_order)

        # RecurrenceProfile.
        recurrence = RecurrenceProfile(
            account_id=str(account.id),
            label="Coffee",
        )
        db_session.add(recurrence)

        # Event.
        event = Event(
            event_type="balance_update",
            source_type="sync",
            account_id=str(account.id),
            user_id=str(user.id),
            payload={"amount": "100.00"},
        )
        db_session.add(event)

        # SyncRun at account level.
        sync_run_account = SyncRun(
            provider_connection_id=str(connection.id),
            account_id=str(account.id),
            status="completed",
        )
        db_session.add(sync_run_account)

        # SyncRun at connection level (no account).
        sync_run_conn = SyncRun(
            provider_connection_id=str(connection.id),
            status="completed",
        )
        db_session.add(sync_run_conn)

        # Alarm definition + account assignment.
        alarm = AlarmDefinition(
            user_id=str(user.id),
            name="Low balance",
            status="active",
        )
        db_session.add(alarm)
        await db_session.flush()

        assignment = AlarmAccountAssignment(
            alarm_id=str(alarm.id),
            account_id=str(account.id),
        )
        db_session.add(assignment)

        # AccountIdentity whose master points at this account (nullable FK → accounts.id).
        # Identities are user-level nodes: the row must survive the delete with its
        # master_account_id cleared, not be deleted.
        identity = AccountIdentity(
            user_id=str(user.id),
            master_account_id=str(account.id),
            origin="auto",
        )
        db_session.add(identity)

        # AccountIdentityAssertion — NOT NULL FKs to accounts.id on both sides; must be
        # deleted along with the account or the cascade hits a FOREIGN KEY constraint.
        assertion_identity = AccountIdentityAssertion(
            user_id=str(user.id),
            kind="same",
            account_a_id=str(account.id),
            account_b_id=str(account.id),
            created_at=datetime.now(UTC),
        )
        db_session.add(assertion_identity)
        await db_session.flush()

        await db_session.commit()

        return (
            connection,
            account,
            card,
            txn,
            pending,
            balance,
            card_balance,
            direct_debit,
            standing_order,
            recurrence,
            event,
            sync_run_account,
            sync_run_conn,
            alarm,
            assignment,
            identity,
            assertion_identity,
        )


async def _build_unrelated_connection(db_session, user):
    """A second connection with minimal data — must survive the first delete."""
    enc = EncryptionService()
    dek = enc.decrypt_dek(user.encrypted_dek)
    with enc.user_dek_context(dek):
        connection = ProviderConnection(
            user_id=str(user.id),
            provider_type="test-provider",
            display_name="Unrelated connection",
            status="active",
            auth_status="connected",
        )
        db_session.add(connection)
        await db_session.flush()

        account = Account(
            user_id=str(user.id),
            provider_connection_id=str(connection.id),
            provider_account_id="prov-acc-unrelated-1",
            account_type="current",
            currency="GBP",
            display_name="Unrelated account",
            is_active=True,
            raw_payload={},
        )
        db_session.add(account)
        await db_session.flush()

        txn = Transaction(
            account_id=str(account.id),
            provider_transaction_id="ptxn-unrelated-1",
            status="settled",
            dedup_hash="hash-unrelated-1",
        )
        db_session.add(txn)
        await db_session.commit()

        return connection, account, txn


@pytest.mark.asyncio
async def test_delete_connection_cascades_all_children(client, test_user, db_session):
    """DELETE /connections/{id} → 204, all dependent rows gone."""
    user, password = test_user
    await _login(client, user.username, password)

    (
        connection,
        account,
        card,
        txn,
        pending,
        balance,
        card_balance,
        direct_debit,
        standing_order,
        recurrence,
        event,
        sync_run_account,
        sync_run_conn,
        alarm,
        assignment,
        identity,
        assertion_identity,
    ) = await _build_connection_with_data(db_session, user)

    # Capture all IDs as plain strings BEFORE the HTTP call — after expire_all()
    # accessing .id on a stale ORM object triggers a sync lazy-load which fails in
    # an async context.
    connection_id = str(connection.id)
    account_id = str(account.id)
    card_id = str(card.id)
    txn_id = str(txn.id)
    pending_id = str(pending.id)
    balance_id = str(balance.id)
    card_balance_id = str(card_balance.id)
    direct_debit_id = str(direct_debit.id)
    standing_order_id = str(standing_order.id)
    recurrence_id = str(recurrence.id)
    event_id = str(event.id)
    sync_run_account_id = str(sync_run_account.id)
    sync_run_conn_id = str(sync_run_conn.id)
    alarm_id = str(alarm.id)
    assignment_id = str(assignment.id)
    identity_id = str(identity.id)
    assertion_identity_id = str(assertion_identity.id)

    response = await client.delete(f"/api/v1/connections/{connection_id}")
    assert response.status_code == 204

    # The test db_session and the HTTP client use separate AsyncSession instances.
    # expire_all() drops the identity-map cache so subsequent queries go to the DB.
    # Select only unencrypted primary-key columns — avoids needing a DEK context
    # in this assertion-only code path.
    async def exists(model, pk_value: str) -> bool:
        result = await db_session.execute(
            select(model.__table__.c.id).where(model.__table__.c.id == pk_value)
        )
        return result.scalar_one_or_none() is not None

    # Connection gone.
    assert not await exists(ProviderConnection, connection_id)
    # Account gone.
    assert not await exists(Account, account_id)
    # Card gone.
    assert not await exists(Card, card_id)
    # Transaction gone.
    assert not await exists(Transaction, txn_id)
    # PendingTransaction gone.
    assert not await exists(PendingTransaction, pending_id)
    # Balance (account-linked) gone.
    assert not await exists(Balance, balance_id)
    # Balance (card-linked) gone.
    assert not await exists(Balance, card_balance_id)
    # DirectDebit gone.
    assert not await exists(DirectDebit, direct_debit_id)
    # StandingOrder gone.
    assert not await exists(StandingOrder, standing_order_id)
    # RecurrenceProfile gone.
    assert not await exists(RecurrenceProfile, recurrence_id)
    # Event gone.
    assert not await exists(Event, event_id)
    # Both SyncRuns gone.
    assert not await exists(SyncRun, sync_run_account_id)
    assert not await exists(SyncRun, sync_run_conn_id)
    # AlarmAccountAssignment gone.
    assert not await exists(AlarmAccountAssignment, assignment_id)
    # AlarmDefinition preserved (user-level, not connection-level).
    assert await exists(AlarmDefinition, alarm_id)
    # AccountIdentityAssertion gone (NOT NULL FKs to the removed account).
    assert not await exists(AccountIdentityAssertion, assertion_identity_id)
    # AccountIdentity preserved (user-level node) but its master pointer cleared.
    assert await exists(AccountIdentity, identity_id)
    master = await db_session.execute(
        select(AccountIdentity.__table__.c.master_account_id).where(
            AccountIdentity.__table__.c.id == identity_id
        )
    )
    assert master.scalar_one() is None


@pytest.mark.asyncio
async def test_delete_connection_does_not_touch_unrelated_connection(client, test_user, db_session):
    """Deleting one connection must not affect a second connection's data."""
    user, password = test_user
    await _login(client, user.username, password)

    (connection, *_) = await _build_connection_with_data(db_session, user)
    unrelated_conn, unrelated_account, unrelated_txn = await _build_unrelated_connection(
        db_session, user
    )

    # Capture IDs before HTTP call (see note in test above).
    connection_id = str(connection.id)
    unrelated_conn_id = str(unrelated_conn.id)
    unrelated_account_id = str(unrelated_account.id)
    unrelated_txn_id = str(unrelated_txn.id)

    response = await client.delete(f"/api/v1/connections/{connection_id}")
    assert response.status_code == 204

    async def exists(model, pk_value: str) -> bool:
        result = await db_session.execute(
            select(model.__table__.c.id).where(model.__table__.c.id == pk_value)
        )
        return result.scalar_one_or_none() is not None

    # Unrelated connection data intact.
    assert await exists(ProviderConnection, unrelated_conn_id)
    assert await exists(Account, unrelated_account_id)
    assert await exists(Transaction, unrelated_txn_id)


@pytest.mark.asyncio
async def test_delete_connection_403_for_other_user(client, test_user, another_user, db_session):
    """A different user must get 403 when trying to delete someone else's connection."""
    user, _ = test_user
    other_user, other_password = another_user

    enc = EncryptionService()
    dek = enc.decrypt_dek(user.encrypted_dek)
    with enc.user_dek_context(dek):
        connection = ProviderConnection(
            user_id=str(user.id),
            provider_type="test-provider",
            display_name="Owned by user1",
            status="active",
            auth_status="connected",
        )
        db_session.add(connection)
        await db_session.commit()

    await _login(client, other_user.username, other_password)

    response = await client.delete(f"/api/v1/connections/{connection.id}")
    assert response.status_code == 403


@pytest.mark.asyncio
async def test_delete_connection_404_for_missing_id(client, test_user):
    """Deleting a non-existent connection id returns 404."""
    user, password = test_user
    await _login(client, user.username, password)

    response = await client.delete("/api/v1/connections/00000000-0000-0000-0000-000000000000")
    assert response.status_code == 404


@pytest.mark.asyncio
async def test_list_connections_returns_all_in_scope(client, test_user, db_session):
    """Every connection in scope is listed. Under the consent-gated invariant, OAuth rows
    only exist after consent succeeds, so there are no inactive orphans to hide — a lingering
    OAuthState no longer suppresses its connection from the list."""
    user, password = test_user

    enc = EncryptionService()
    dek = enc.decrypt_dek(user.encrypted_dek)
    with enc.user_dek_context(dek):
        # 1. Completed OAuth connection — shown.
        active = ProviderConnection(
            user_id=str(user.id),
            provider_type="truelayer",
            display_name="Completed",
            status="active",
            auth_status="connected",
        )
        # 2. Legacy inactive OAuth row with a lingering OAuthState — pre-dates the migration;
        #    no longer hidden now that the list filter is gone.
        abandoned = ProviderConnection(
            user_id=str(user.id),
            provider_type="truelayer",
            display_name="Abandoned",
            status="inactive",
            auth_status="connected",
        )
        # 3. File/credential connection mid-setup — inactive, NO OAuthState — shown.
        file_pending = ProviderConnection(
            user_id=str(user.id),
            provider_type="json",
            display_name="File pending",
            status="inactive",
            auth_status="connected",
        )
        db_session.add_all([active, abandoned, file_pending])
        await db_session.flush()

        db_session.add(
            OAuthState(
                state="abandoned-state-token",
                provider_type="truelayer",
                connection_id=str(abandoned.id),
                user_id=str(user.id),
                expires_at=datetime.now(UTC) + timedelta(minutes=5),
            )
        )
        await db_session.commit()

    active_id, abandoned_id, file_id = str(active.id), str(abandoned.id), str(file_pending.id)

    await _login(client, user.username, password)
    response = await client.get("/api/v1/connections")
    assert response.status_code == 200
    ids = {item["id"] for item in response.json()}

    assert active_id in ids
    assert file_id in ids
    assert abandoned_id in ids


# ── Move A: merge triggers dedup sync enqueue ─────────────────────────────────


async def _build_two_connections_for_merge(db_session, user):
    """Seed two connections, each with one account, no identity assigned yet."""
    enc = EncryptionService()
    dek = enc.decrypt_dek(user.encrypted_dek)
    with enc.user_dek_context(dek):
        conn_a = ProviderConnection(
            user_id=str(user.id),
            provider_type="json",
            display_name="Merge conn A",
            status="active",
            auth_status="connected",
            credentials_encrypted={},
            config={},
        )
        conn_b = ProviderConnection(
            user_id=str(user.id),
            provider_type="json",
            display_name="Merge conn B",
            status="active",
            auth_status="connected",
            credentials_encrypted={},
            config={},
        )
        db_session.add_all([conn_a, conn_b])
        await db_session.flush()

        acct_a = Account(
            user_id=str(user.id),
            provider_connection_id=str(conn_a.id),
            provider_account_id="merge-prov-a",
            account_type="current",
            currency="GBP",
            display_name="Merge account A",
            is_active=True,
            raw_payload={},
        )
        acct_b = Account(
            user_id=str(user.id),
            provider_connection_id=str(conn_b.id),
            provider_account_id="merge-prov-b",
            account_type="current",
            currency="GBP",
            display_name="Merge account B",
            is_active=True,
            raw_payload={},
        )
        db_session.add_all([acct_a, acct_b])
        await db_session.commit()

    return conn_a, conn_b, acct_a, acct_b


@pytest.mark.asyncio
async def test_merge_enqueues_sync_for_survivor_connections(client, test_user, db_session):
    """Move A (A-2): POST /identities/merge enqueues one sync per distinct connection
    under the survivor identity, and returns HTTP 200 / MergeResponse even when kiq raises.
    """
    user, password = test_user
    await _login(client, user.username, password)

    conn_a, conn_b, acct_a, acct_b = await _build_two_connections_for_merge(db_session, user)
    acct_a_id = str(acct_a.id)
    acct_b_id = str(acct_b.id)
    conn_a_id = str(conn_a.id)
    conn_b_id = str(conn_b.id)

    # ── sub-test 1: kiq succeeds — assert called once per distinct connection ──
    mock_kiq = AsyncMock(return_value=None)
    with patch("manifold.tasks.sync.sync_connection.kiq", mock_kiq):
        response = await client.post(
            "/api/v1/identities/merge",
            json={"account_ids": [acct_a_id, acct_b_id]},
        )

    assert response.status_code == 200
    data = response.json()
    assert "identity_id" in data
    assert set(data["account_ids"]) == {acct_a_id, acct_b_id}

    # kiq must be called once for each distinct connection under the survivor.
    assert mock_kiq.call_count == 2
    called_with = {call.args[0] for call in mock_kiq.call_args_list}
    assert called_with == {conn_a_id, conn_b_id}

    # ── sub-test 2: kiq raises — HTTP 200 still returned, no exception propagated ──
    # Need a fresh pair of accounts (previous merge already joined them).
    enc = EncryptionService()
    dek = enc.decrypt_dek(user.encrypted_dek)
    with enc.user_dek_context(dek):
        conn_c = ProviderConnection(
            user_id=str(user.id),
            provider_type="json",
            display_name="Merge conn C",
            status="active",
            auth_status="connected",
            credentials_encrypted={},
            config={},
        )
        conn_d = ProviderConnection(
            user_id=str(user.id),
            provider_type="json",
            display_name="Merge conn D",
            status="active",
            auth_status="connected",
            credentials_encrypted={},
            config={},
        )
        db_session.add_all([conn_c, conn_d])
        await db_session.flush()

        acct_c = Account(
            user_id=str(user.id),
            provider_connection_id=str(conn_c.id),
            provider_account_id="merge-prov-c",
            account_type="current",
            currency="GBP",
            display_name="Merge account C",
            is_active=True,
            raw_payload={},
        )
        acct_d = Account(
            user_id=str(user.id),
            provider_connection_id=str(conn_d.id),
            provider_account_id="merge-prov-d",
            account_type="current",
            currency="GBP",
            display_name="Merge account D",
            is_active=True,
            raw_payload={},
        )
        db_session.add_all([acct_c, acct_d])
        await db_session.commit()

    failing_kiq = AsyncMock(side_effect=RuntimeError("Redis down"))
    with patch("manifold.tasks.sync.sync_connection.kiq", failing_kiq):
        response2 = await client.post(
            "/api/v1/identities/merge",
            json={"account_ids": [str(acct_c.id), str(acct_d.id)]},
        )

    # Must still succeed — enqueue failure must not affect the HTTP response.
    assert response2.status_code == 200
    assert "identity_id" in response2.json()

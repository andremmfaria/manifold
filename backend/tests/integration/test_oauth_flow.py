"""OAuth deferred-connection persistence tests.

Covers:
  1. First-connect happy path — oauth/start → callback → connection created.
  2. Re-auth path — existing connection updated, no duplicate spawned.
  3. Abandon path — expired first-connect OAuthState purged by sweeper, no connection left.
  4. Guards — POST /connections rejects oauth providers; oauth/start rejects file providers.
"""

from __future__ import annotations

from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, patch

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from manifold.models.oauth_state import OAuthState
from manifold.models.provider_connection import ProviderConnection
from manifold.security.encryption import EncryptionService


async def _login(client, username: str, password: str):
    return await client.post(
        "/api/v1/auth/login",
        json={"username": username, "password": password},
    )


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _fake_token_payload() -> dict:
    return {
        "access_token": "test-access-token",
        "refresh_token": "test-refresh-token",
        "expires_in": 3600,
        "expires_at": (datetime.now(UTC) + timedelta(hours=1)).isoformat(),
    }


async def _count_connections(db_session: AsyncSession) -> int:
    result = await db_session.execute(select(ProviderConnection.__table__.c.id))
    return len(result.all())


async def _count_oauth_states(db_session: AsyncSession) -> int:
    result = await db_session.execute(select(OAuthState.__table__.c.id))
    return len(result.all())


# ---------------------------------------------------------------------------
# Test 1: First-connect happy path
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_oauth_first_connect_happy_path(client, test_user, db_session: AsyncSession):
    """POST /connections/oauth/start returns auth_url, creates OAuthState with connection_id=NULL.
    Callback creates exactly one ProviderConnection active+connected; OAuthState deleted."""
    user, password = test_user
    await _login(client, user.username, password)

    # ── oauth/start ──────────────────────────────────────────────────────────
    with patch(
        "manifold.providers.auth.oauth2.OAuth2CodeFlowAuth.get_auth_url",
        new_callable=AsyncMock,
        return_value="https://auth.example.com/oauth?state=TEST",
    ):
        resp = await client.post(
            "/api/v1/connections/oauth/start",
            json={"provider_type": "truelayer", "display_name": "My Bank"},
        )

    assert resp.status_code == 200, resp.text
    auth_url = resp.json()["auth_url"]
    assert auth_url  # truthy

    # No connection row yet.
    assert await _count_connections(db_session) == 0

    # Exactly one OAuthState with connection_id=NULL, correct user_id.
    # Select only unencrypted columns — avoids needing a DEK context here.
    result = await db_session.execute(
        select(
            OAuthState.__table__.c.state,
            OAuthState.__table__.c.connection_id,
            OAuthState.__table__.c.user_id,
            OAuthState.__table__.c.provider_type,
        )
    )
    states = result.all()
    assert len(states) == 1
    oauth_state_row = states[0]
    assert oauth_state_row.connection_id is None
    assert str(oauth_state_row.user_id) == str(user.id)
    assert oauth_state_row.provider_type == "truelayer"
    state_token = oauth_state_row.state

    # ── callback ─────────────────────────────────────────────────────────────
    with patch(
        "manifold.providers.auth.oauth2.OAuth2CodeFlowAuth.exchange_code",
        new_callable=AsyncMock,
        return_value=_fake_token_payload(),
    ):
        cb_resp = await client.get(
            "/api/v1/providers/truelayer/callback",
            params={"code": "auth-code-123", "state": state_token},
        )

    assert cb_resp.status_code == 200, cb_resp.text
    body = cb_resp.json()
    assert body["status"] == "connected"
    assert "/connections/" in body["redirect"]

    # Exactly one connection, active + connected.
    assert await _count_connections(db_session) == 1
    conn_result = await db_session.execute(
        select(
            ProviderConnection.__table__.c.id,
            ProviderConnection.__table__.c.status,
            ProviderConnection.__table__.c.auth_status,
            ProviderConnection.__table__.c.user_id,
        )
    )
    row = conn_result.one()
    assert row.status == "active"
    assert row.auth_status == "connected"
    assert str(row.user_id) == str(user.id)

    # OAuthState deleted.
    assert await _count_oauth_states(db_session) == 0

    # display_name preserved — need DEK context.
    enc = EncryptionService()
    dek = enc.decrypt_dek(user.encrypted_dek)
    with enc.user_dek_context(dek):
        conn_full = await db_session.get(ProviderConnection, row.id)
        assert conn_full is not None
        assert conn_full.display_name == "My Bank"


# ---------------------------------------------------------------------------
# Test 2: Re-auth path — no duplicate spawned
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_oauth_reauth_updates_not_duplicates(client, test_user, db_session: AsyncSession):
    """GET /connections/{id}/auth-url sets connection_id on OAuthState.
    Callback updates the same connection; id unchanged, no new row."""
    user, password = test_user
    await _login(client, user.username, password)

    # Seed an existing (expired-consent) connection.
    enc = EncryptionService()
    dek = enc.decrypt_dek(user.encrypted_dek)
    with enc.user_dek_context(dek):
        existing = ProviderConnection(
            user_id=str(user.id),
            provider_type="truelayer",
            display_name="Old Bank",
            status="active",
            auth_status="refresh_failed",
            credentials_encrypted={"access_token": "old-token"},
            config={},
        )
        db_session.add(existing)
        await db_session.commit()

    existing_id = str(existing.id)
    assert await _count_connections(db_session) == 1

    # ── get auth-url for re-auth ──────────────────────────────────────────
    with patch(
        "manifold.providers.auth.oauth2.OAuth2CodeFlowAuth.get_auth_url",
        new_callable=AsyncMock,
        return_value="https://auth.example.com/oauth?state=REAUTH",
    ):
        url_resp = await client.get(f"/api/v1/connections/{existing_id}/auth-url")

    assert url_resp.status_code == 200, url_resp.text

    # OAuthState has connection_id set to existing connection.
    result = await db_session.execute(
        select(
            OAuthState.__table__.c.state,
            OAuthState.__table__.c.connection_id,
        )
    )
    states = result.all()
    assert len(states) == 1
    assert str(states[0].connection_id) == existing_id
    state_token = states[0].state

    # ── callback ──────────────────────────────────────────────────────────
    with patch(
        "manifold.providers.auth.oauth2.OAuth2CodeFlowAuth.exchange_code",
        new_callable=AsyncMock,
        return_value=_fake_token_payload(),
    ):
        cb_resp = await client.get(
            "/api/v1/providers/truelayer/callback",
            params={"code": "auth-code-456", "state": state_token},
        )

    assert cb_resp.status_code == 200, cb_resp.text

    # Still exactly one connection — same id.
    assert await _count_connections(db_session) == 1
    conn_result = await db_session.execute(
        select(
            ProviderConnection.__table__.c.id,
            ProviderConnection.__table__.c.status,
            ProviderConnection.__table__.c.auth_status,
        )
    )
    row = conn_result.one()
    assert str(row.id) == existing_id
    assert row.status == "active"
    assert row.auth_status == "connected"

    # OAuthState deleted.
    assert await _count_oauth_states(db_session) == 0


# ---------------------------------------------------------------------------
# Test 3: Abandon path — sweeper purges expired first-connect OAuthState
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_oauth_abandon_sweeper_purges_state(
    db_engine,
    db_session: AsyncSession,
    test_user,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """oauth/start then never callback → OAuthState(connection_id=NULL) exists, no connection.
    After sweeper with expired state → state purged, still zero connections."""
    from manifold import database
    from manifold.tasks import maintenance

    user, _ = test_user
    enc = EncryptionService()
    dek = enc.decrypt_dek(user.encrypted_dek)

    now = datetime.now(UTC)
    with enc.user_dek_context(dek):
        abandoned_state = OAuthState(
            state="abandon-test-token",
            provider_type="truelayer",
            connection_id=None,
            user_id=str(user.id),
            display_name="Abandoned attempt",
            expires_at=now - timedelta(minutes=1),  # already expired
        )
        db_session.add(abandoned_state)
        await db_session.commit()

    # No connection row.
    assert await _count_connections(db_session) == 0
    # One expired OAuthState.
    assert await _count_oauth_states(db_session) == 1

    session_factory = async_sessionmaker(db_engine, expire_on_commit=False)

    @asynccontextmanager
    async def override_db_session():
        async with session_factory() as session:
            yield session

    monkeypatch.setattr(database, "db_session", override_db_session)
    monkeypatch.setattr(maintenance.settings, "sync_run_retention_days", 0)
    monkeypatch.setattr(maintenance.settings, "notification_delivery_retention_days", 0)
    monkeypatch.setattr(maintenance.settings, "alarm_evaluation_retention_days", 0)
    monkeypatch.setattr(maintenance.settings, "event_retention_days", 0)

    results = await maintenance.run_data_retention_jobs()
    assert results["abandoned_oauth_states"] == 1

    # State purged, still no connections.
    assert await _count_oauth_states(db_session) == 0
    assert await _count_connections(db_session) == 0


# ---------------------------------------------------------------------------
# Test 4: Guards
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_post_connections_rejects_oauth_provider(client, test_user):
    """POST /connections with an oauth provider → 400 use_oauth_start."""
    user, password = test_user
    await _login(client, user.username, password)

    resp = await client.post(
        "/api/v1/connections",
        json={"provider_type": "truelayer", "display_name": "Test"},
    )
    assert resp.status_code == 400
    assert resp.json()["detail"]["error"] == "use_oauth_start"


@pytest.mark.asyncio
async def test_oauth_start_rejects_file_provider(client, test_user):
    """POST /connections/oauth/start with a file provider → 400 not_oauth_provider."""
    user, password = test_user
    await _login(client, user.username, password)

    resp = await client.post(
        "/api/v1/connections/oauth/start",
        json={"provider_type": "json"},
    )
    assert resp.status_code == 400
    assert resp.json()["detail"]["error"] == "not_oauth_provider"

"""Integration tests for session-settings API and idle timeout enforcement."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select

from manifold.models.session_settings import InstanceSessionSettings
from manifold.models.user import UserSession


async def _login(client, username: str, password: str):
    return await client.post(
        "/api/v1/auth/login",
        json={"username": username, "password": password},
    )


# ---------------------------------------------------------------------------
# GET /api/v1/session-settings
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_get_session_settings_non_superadmin_is_403(client, test_user):
    user, password = test_user
    await _login(client, user.username, password)

    response = await client.get("/api/v1/session-settings")

    assert response.status_code == 403


@pytest.mark.asyncio
async def test_get_session_settings_no_row_returns_default(client, superadmin_user):
    admin, password = superadmin_user
    await _login(client, admin.username, password)

    response = await client.get("/api/v1/session-settings")

    assert response.status_code == 200
    data = response.json()
    assert data["idle_ttl_seconds"] == 900
    assert data["updated_at"] is None


# ---------------------------------------------------------------------------
# PUT /api/v1/session-settings
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_put_session_settings_happy_path(client, superadmin_user, db_session):
    admin, password = superadmin_user
    await _login(client, admin.username, password)

    response = await client.put(
        "/api/v1/session-settings",
        json={"idle_ttl_seconds": 1800},
    )

    assert response.status_code == 200
    data = response.json()
    assert data["idle_ttl_seconds"] == 1800
    assert data["updated_at"] is not None

    # Verify persisted
    db_session.expire_all()
    row = await db_session.get(InstanceSessionSettings, "default")
    assert row is not None
    assert row.idle_ttl_seconds == 1800


@pytest.mark.asyncio
async def test_put_session_settings_non_superadmin_is_403(client, test_user):
    user, password = test_user
    await _login(client, user.username, password)

    response = await client.put(
        "/api/v1/session-settings",
        json={"idle_ttl_seconds": 1800},
    )

    assert response.status_code == 403


@pytest.mark.asyncio
async def test_put_session_settings_below_min_is_422(client, superadmin_user):
    admin, password = superadmin_user
    await _login(client, admin.username, password)

    response = await client.put(
        "/api/v1/session-settings",
        json={"idle_ttl_seconds": 60},  # below 600
    )

    assert response.status_code == 422


@pytest.mark.asyncio
async def test_put_session_settings_above_max_is_422(client, superadmin_user):
    admin, password = superadmin_user
    await _login(client, admin.username, password)

    response = await client.put(
        "/api/v1/session-settings",
        json={"idle_ttl_seconds": 99999},  # above 28800
    )

    assert response.status_code == 422


# ---------------------------------------------------------------------------
# Idle timeout enforcement
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_idle_expired_session_returns_401(client, test_user, db_session):
    """Request after idle_expires_at → 401 and session revoked with reason 'idle_timeout'."""
    user, password = test_user
    login_resp = await _login(client, user.username, password)
    assert login_resp.status_code == 200

    # Retrieve the session and push idle_expires_at into the past
    result = await db_session.execute(
        select(UserSession).where(UserSession.user_id == str(user.id))
    )
    session_row = result.scalar_one()
    session_row.idle_expires_at = datetime.now(UTC) - timedelta(seconds=1)
    await db_session.commit()

    # Next authenticated request must be rejected
    me_resp = await client.get("/api/v1/auth/me")
    assert me_resp.status_code == 401

    # Session must now be revoked with the correct reason
    await db_session.refresh(session_row)
    assert session_row.revoked_at is not None
    assert session_row.revoke_reason == "idle_timeout"


@pytest.mark.asyncio
async def test_active_session_bumps_idle_expiry(client, test_user, db_session):
    """A request within the idle window bumps idle_expires_at."""
    user, password = test_user
    login_resp = await _login(client, user.username, password)
    assert login_resp.status_code == 200

    result = await db_session.execute(
        select(UserSession).where(UserSession.user_id == str(user.id))
    )
    session_row = result.scalar_one()

    # Push last_seen_at far enough back so the throttle doesn't suppress the bump
    session_row.last_seen_at = datetime.now(UTC) - timedelta(seconds=60)
    original_expires = datetime.now(UTC) + timedelta(seconds=600)
    session_row.idle_expires_at = original_expires
    await db_session.commit()

    me_resp = await client.get("/api/v1/auth/me")
    assert me_resp.status_code == 200

    await db_session.refresh(session_row)
    # idle_expires_at must have been pushed forward
    new_expires = session_row.idle_expires_at
    if new_expires is not None and new_expires.tzinfo is None:
        new_expires = new_expires.replace(tzinfo=UTC)
    assert new_expires is not None
    if original_expires.tzinfo is None:
        original_expires = original_expires.replace(tzinfo=UTC)
    assert new_expires > original_expires


# ---------------------------------------------------------------------------
# Heartbeat endpoint
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_heartbeat_resets_to_now_plus_ttl(client, test_user, db_session):
    user, password = test_user
    await _login(client, user.username, password)

    result = await db_session.execute(
        select(UserSession).where(UserSession.user_id == str(user.id))
    )
    session_row = result.scalar_one()
    # Set idle_expires_at to something short
    session_row.idle_expires_at = datetime.now(UTC) + timedelta(seconds=60)
    await db_session.commit()

    before = datetime.now(UTC)
    response = await client.post("/api/v1/auth/heartbeat")
    after = datetime.now(UTC)

    assert response.status_code == 200
    data = response.json()
    assert "idle_expires_at" in data
    assert "idle_ttl_seconds" in data
    ttl = data["idle_ttl_seconds"]
    assert ttl >= 600

    expires = datetime.fromisoformat(data["idle_expires_at"])
    if expires.tzinfo is None:
        expires = expires.replace(tzinfo=UTC)
    assert expires >= before + timedelta(seconds=ttl - 2)
    assert expires <= after + timedelta(seconds=ttl + 2)


# ---------------------------------------------------------------------------
# Extend endpoint
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_extend_sets_exactly_600_seconds(client, test_user, db_session):
    user, password = test_user
    await _login(client, user.username, password)

    before = datetime.now(UTC)
    response = await client.post("/api/v1/auth/extend")
    after = datetime.now(UTC)

    assert response.status_code == 200
    data = response.json()
    expires = datetime.fromisoformat(data["idle_expires_at"])
    if expires.tzinfo is None:
        expires = expires.replace(tzinfo=UTC)
    assert expires >= before + timedelta(seconds=598)
    assert expires <= after + timedelta(seconds=602)


# ---------------------------------------------------------------------------
# Login / me / refresh include idle fields
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_login_response_includes_idle_fields(client, test_user):
    user, password = test_user
    response = await _login(client, user.username, password)

    assert response.status_code == 200
    data = response.json()
    assert "idle_expires_at" in data
    assert data["idle_expires_at"] is not None
    assert "idle_ttl_seconds" in data
    assert isinstance(data["idle_ttl_seconds"], int)


@pytest.mark.asyncio
async def test_me_response_includes_idle_fields(client, test_user):
    user, password = test_user
    await _login(client, user.username, password)

    response = await client.get("/api/v1/auth/me")

    assert response.status_code == 200
    data = response.json()
    assert "idle_expires_at" in data
    assert data["idle_expires_at"] is not None
    assert "idle_ttl_seconds" in data
    assert isinstance(data["idle_ttl_seconds"], int)


@pytest.mark.asyncio
async def test_refresh_response_includes_idle_fields(client, test_user):
    user, password = test_user
    await _login(client, user.username, password)

    response = await client.post("/api/v1/auth/refresh")

    assert response.status_code == 200
    data = response.json()
    assert "idle_expires_at" in data
    assert data["idle_expires_at"] is not None
    assert "idle_ttl_seconds" in data
    assert isinstance(data["idle_ttl_seconds"], int)

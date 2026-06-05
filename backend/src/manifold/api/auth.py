from __future__ import annotations

import secrets
from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, Cookie, Depends, HTTPException, Request, Response
from jose import jwt
from sqlalchemy import or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from manifold.api.deps import (
    get_current_session,
    get_current_session_by_sid,
    get_current_user,
    get_current_user_allow_password_change,
    get_session,
    revoke_session_tokens,
)
from manifold.api.session_settings import get_idle_ttl_seconds
from manifold.config import settings
from manifold.domain.users import hash_password, verify_password
from manifold.models.user import RefreshToken, User, UserSession
from manifold.schemas.auth import (
    ChangePasswordRequest,
    HeartbeatResponse,
    LoginRequest,
    MeResponse,
    SessionResponse,
    TokenResponse,
)
from manifold.security.encryption import EncryptionService

router = APIRouter()

ACCESS_COOKIE_NAME = "access_token"
REFRESH_COOKIE_NAME = "refresh_token"
DEVICE_COOKIE_NAME = "device_binding"


def _utc_now() -> datetime:
    return datetime.now(UTC)


def _coerce_utc(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=UTC)
    return value.astimezone(UTC)


def _cookie_params(max_age: int) -> dict:
    return {
        "httponly": True,
        "samesite": "lax",
        "secure": settings.secure_cookies,
        "max_age": max_age,
        "path": "/",
    }


def _idle_remaining_seconds(idle_expires_at: datetime | None) -> int | None:
    """Seconds from now until idle expiry, computed against the server clock.

    Returned to clients so they can anchor their countdown to their own clock,
    making it immune to client/server clock skew.
    """
    if idle_expires_at is None:
        return None
    if idle_expires_at.tzinfo is None:
        idle_expires_at = idle_expires_at.replace(tzinfo=UTC)
    return max(0, int((idle_expires_at - _utc_now()).total_seconds()))


def _serialize_me(
    user: User,
    user_session: UserSession | None = None,
    idle_ttl_seconds: int | None = None,
) -> MeResponse:
    idle_expires_at = None
    if user_session is not None and user_session.idle_expires_at is not None:
        idle_expires_at = user_session.idle_expires_at
        if idle_expires_at.tzinfo is None:
            idle_expires_at = idle_expires_at.replace(tzinfo=UTC)
    return MeResponse(
        id=str(user.id),
        username=user.username,
        role=user.role,
        mustChangePassword=user.must_change_password,
        first_name=user.first_name,
        last_name=user.last_name,
        idle_expires_at=idle_expires_at,
        idle_expires_in_seconds=_idle_remaining_seconds(idle_expires_at),
        idle_ttl_seconds=idle_ttl_seconds,
    )


def _issue_access_token(user: User, user_session: UserSession) -> tuple[str, int]:
    expires_in = settings.access_token_expire_minutes * 60
    payload = {
        "sub": str(user.id),
        "role": user.role,
        "sid": str(user_session.id),
        "exp": _utc_now() + timedelta(minutes=settings.access_token_expire_minutes),
    }
    token = jwt.encode(payload, EncryptionService().jwt_signing_key, algorithm="HS256")
    return token, expires_in


async def _create_refresh_token(
    session: AsyncSession,
    user: User,
    user_session: UserSession,
) -> str:
    raw_token = secrets.token_urlsafe(48)
    token_hash = EncryptionService().hash_token(raw_token)
    refresh = RefreshToken(
        user_id=user.id,
        session_id=user_session.id,
        token_hash=token_hash,
        expires_at=_utc_now() + timedelta(days=settings.refresh_token_expire_days),
    )
    session.add(refresh)
    await session.flush()
    return raw_token


async def _find_active_session_for_browser(
    session: AsyncSession,
    user_id: str,
    user_agent: str | None,
) -> UserSession | None:
    """Return the active (non-revoked) session matching this user + user-agent, if any.

    Dedupe key = (user_id, user_agent). user_agent is the most stable browser identity we
    capture at login time. We deliberately exclude device_label and IP from the key: labels
    can change between logins and IPs change on roaming devices, while user-agent stays
    constant for a given browser installation. If user_agent is None we skip deduplication
    (can't reliably identify the browser) and always create a new session.
    """
    if user_agent is None:
        return None
    result = await session.execute(
        select(UserSession).where(
            UserSession.user_id == user_id,
            UserSession.user_agent == user_agent,
            UserSession.revoked_at.is_(None),
        )
    )
    return result.scalars().first()


@router.post("/login", operation_id="login", response_model=TokenResponse)
async def login(
    payload: LoginRequest,
    request: Request,
    response: Response,
    session: AsyncSession = Depends(get_session),
) -> TokenResponse:
    identifier = payload.username
    result = await session.execute(
        select(User).where(
            or_(
                User.username == identifier,
                User.email == identifier.lower(),
            )
        )
    )
    user = result.scalar_one_or_none()
    if user is None or not user.is_active:
        raise HTTPException(status_code=401, detail={"error": "invalid_credentials"})
    if not verify_password(payload.password, user.password_hash):
        raise HTTPException(status_code=401, detail={"error": "invalid_credentials"})

    incoming_user_agent = request.headers.get("user-agent")
    existing_session = await _find_active_session_for_browser(
        session, str(user.id), incoming_user_agent
    )

    ttl = await get_idle_ttl_seconds(session)
    now = _utc_now()
    device_cookie = secrets.token_urlsafe(32)
    if existing_session is not None:
        # Reuse the existing session row for this browser: rotate the device cookie and
        # revoke all old refresh tokens so prior sessions are invalidated, then issue a
        # fresh refresh token tied to the same session id.
        existing_session.device_cookie_hash = EncryptionService().hash_token(device_cookie)
        existing_session.last_seen_at = now
        existing_session.idle_expires_at = now + timedelta(seconds=ttl)
        existing_session.ip_last = request.client.host if request.client else None
        if request.headers.get("x-device-label"):
            existing_session.device_label = request.headers.get("x-device-label")
        await session.execute(
            update(RefreshToken)
            .where(
                RefreshToken.session_id == existing_session.id,
                RefreshToken.revoked_at.is_(None),
            )
            .values(revoked_at=now)
        )
        await session.flush()
        user_session = existing_session
    else:
        user_session = UserSession(
            user_id=user.id,
            device_cookie_hash=EncryptionService().hash_token(device_cookie),
            device_label=request.headers.get("x-device-label"),
            user_agent=incoming_user_agent,
            ip_first=request.client.host if request.client else None,
            ip_last=request.client.host if request.client else None,
            idle_expires_at=now + timedelta(seconds=ttl),
        )
        session.add(user_session)
        await session.flush()

    refresh_token = await _create_refresh_token(session, user, user_session)
    access_token, expires_in = _issue_access_token(user, user_session)
    await session.commit()

    response.set_cookie(
        ACCESS_COOKIE_NAME,
        access_token,
        **_cookie_params(expires_in),
    )
    response.set_cookie(
        REFRESH_COOKIE_NAME,
        refresh_token,
        **_cookie_params(settings.refresh_token_expire_days * 86400),
    )
    response.set_cookie(DEVICE_COOKIE_NAME, device_cookie, **_cookie_params(90 * 86400))
    return TokenResponse(
        access_token=access_token,
        expires_in=expires_in,
        idle_expires_at=user_session.idle_expires_at,
        idle_expires_in_seconds=_idle_remaining_seconds(user_session.idle_expires_at),
        idle_ttl_seconds=ttl,
    )


@router.post("/logout", status_code=204, operation_id="logout", response_model=None)
async def logout(
    response: Response,
    session: AsyncSession = Depends(get_session),
    refresh_token: str | None = Cookie(default=None),
) -> Response:
    if refresh_token:
        token_hash = EncryptionService().hash_token(refresh_token)
        result = await session.execute(
            select(RefreshToken).where(RefreshToken.token_hash == token_hash)
        )
        token_row = result.scalar_one_or_none()
        if token_row is not None:
            await revoke_session_tokens(session, str(token_row.session_id), reason="logout")
            await session.commit()
    response.delete_cookie(ACCESS_COOKIE_NAME, path="/")
    response.delete_cookie(REFRESH_COOKIE_NAME, path="/")
    response.delete_cookie(DEVICE_COOKIE_NAME, path="/")
    response.status_code = 204
    return response


@router.post("/refresh", operation_id="refreshSession", response_model=TokenResponse)
async def refresh(
    response: Response,
    session: AsyncSession = Depends(get_session),
    refresh_token: str | None = Cookie(default=None),
    device_binding: str | None = Cookie(default=None),
) -> TokenResponse:
    if not refresh_token or not device_binding:
        raise HTTPException(status_code=401, detail={"error": "refresh_failed"})
    token_hash = EncryptionService().hash_token(refresh_token)
    result = await session.execute(
        select(RefreshToken).where(RefreshToken.token_hash == token_hash)
    )
    token_row = result.scalar_one_or_none()
    if (
        token_row is None
        or token_row.revoked_at is not None
        or _coerce_utc(token_row.expires_at) <= _utc_now()
    ):
        raise HTTPException(status_code=401, detail={"error": "refresh_failed"})
    user_session = await session.get(UserSession, token_row.session_id)
    if user_session is None or user_session.revoked_at is not None:
        raise HTTPException(status_code=401, detail={"error": "refresh_failed"})
    if user_session.device_cookie_hash != EncryptionService().hash_token(device_binding):
        await revoke_session_tokens(session, str(user_session.id), reason="device_mismatch")
        await session.commit()
        raise HTTPException(status_code=401, detail={"error": "refresh_failed"})

    user = await session.get(User, token_row.user_id)
    if user is None or not user.is_active:
        raise HTTPException(status_code=401, detail={"error": "refresh_failed"})

    ttl = await get_idle_ttl_seconds(session)
    now = _utc_now()
    token_row.revoked_at = now
    user_session.last_seen_at = now
    user_session.idle_expires_at = now + timedelta(seconds=ttl)
    refresh_raw = await _create_refresh_token(session, user, user_session)
    access_token, expires_in = _issue_access_token(user, user_session)
    await session.commit()

    response.set_cookie(
        ACCESS_COOKIE_NAME,
        access_token,
        **_cookie_params(expires_in),
    )
    response.set_cookie(
        REFRESH_COOKIE_NAME,
        refresh_raw,
        **_cookie_params(settings.refresh_token_expire_days * 86400),
    )
    return TokenResponse(
        access_token=access_token,
        expires_in=expires_in,
        idle_expires_at=user_session.idle_expires_at,
        idle_expires_in_seconds=_idle_remaining_seconds(user_session.idle_expires_at),
        idle_ttl_seconds=ttl,
    )


@router.get("/me", operation_id="getMe", response_model=MeResponse)
async def me(
    current_user: User = Depends(get_current_user_allow_password_change),
    user_session: UserSession | None = Depends(get_current_session_by_sid),
    session: AsyncSession = Depends(get_session),
) -> MeResponse:
    # Reachable while must_change_password is set: the response carries that flag so the
    # frontend can route to /change-password. The strict get_current_user would 403 here.
    ttl = await get_idle_ttl_seconds(session) if user_session is not None else None
    return _serialize_me(current_user, user_session, ttl)


@router.post("/heartbeat", operation_id="heartbeat", response_model=HeartbeatResponse)
async def heartbeat(
    current_user: User = Depends(get_current_user),
    user_session: UserSession | None = Depends(get_current_session_by_sid),
    session: AsyncSession = Depends(get_session),
) -> HeartbeatResponse:
    """Reset the idle timer to now + configured TTL.  Any authenticated request also bumps
    the timer (throttled), but heartbeat always forces a full reset."""
    if user_session is None:
        raise HTTPException(status_code=401, detail={"error": "no_session"})
    ttl = await get_idle_ttl_seconds(session)
    now = _utc_now()
    user_session.last_seen_at = now
    user_session.idle_expires_at = now + timedelta(seconds=ttl)
    session.add(user_session)
    await session.commit()
    await session.refresh(user_session)
    return HeartbeatResponse(
        idle_expires_at=user_session.idle_expires_at,
        idle_expires_in_seconds=_idle_remaining_seconds(user_session.idle_expires_at) or 0,
        idle_ttl_seconds=ttl,
    )


@router.post("/extend", operation_id="extendSession", response_model=HeartbeatResponse)
async def extend_session(
    current_user: User = Depends(get_current_user),
    user_session: UserSession | None = Depends(get_current_session_by_sid),
    session: AsyncSession = Depends(get_session),
) -> HeartbeatResponse:
    """Extend the idle timer by exactly 10 minutes from now.

    Use this for explicit user-initiated actions (e.g. modal: "stay logged in?").
    Unlike heartbeat, the TTL is always 600 s regardless of the configured setting.
    """
    if user_session is None:
        raise HTTPException(status_code=401, detail={"error": "no_session"})
    ttl = await get_idle_ttl_seconds(session)
    now = _utc_now()
    user_session.last_seen_at = now
    user_session.idle_expires_at = now + timedelta(seconds=600)
    session.add(user_session)
    await session.commit()
    await session.refresh(user_session)
    return HeartbeatResponse(
        idle_expires_at=user_session.idle_expires_at,
        idle_expires_in_seconds=_idle_remaining_seconds(user_session.idle_expires_at) or 0,
        idle_ttl_seconds=ttl,
    )


@router.patch(
    "/me/password",
    status_code=204,
    operation_id="changePassword",
    response_model=None,
)
async def change_password(
    payload: ChangePasswordRequest,
    current_user: User = Depends(get_current_user_allow_password_change),
    current_session: UserSession | None = Depends(get_current_session),
    session: AsyncSession = Depends(get_session),
) -> Response:
    if not verify_password(payload.current_password, current_user.password_hash):
        raise HTTPException(status_code=401, detail={"error": "invalid_credentials"})
    current_user.password_hash = hash_password(payload.new_password)
    current_user.must_change_password = False
    if current_session is not None:
        await revoke_session_tokens(session, str(current_session.id), reason="password_changed")
    await session.commit()
    return Response(status_code=204)


@router.get("/sessions", operation_id="listSessions", response_model=list[SessionResponse])
async def list_sessions(
    current_user: User = Depends(get_current_user),
    current_session: UserSession | None = Depends(get_current_session),
    session: AsyncSession = Depends(get_session),
) -> list[SessionResponse]:
    result = await session.execute(
        select(UserSession).where(UserSession.user_id == current_user.id)
    )
    sessions = result.scalars().all()
    current_session_id = current_session.id if current_session is not None else None
    return [
        SessionResponse(
            id=str(item.id),
            device_label=item.device_label,
            user_agent=item.user_agent,
            ip_first=item.ip_first,
            ip_last=item.ip_last,
            last_seen_at=item.last_seen_at.isoformat(),
            created_at=item.created_at.isoformat(),
            revoked_at=item.revoked_at.isoformat() if item.revoked_at else None,
            is_current=item.id == current_session_id,
        )
        for item in sessions
        if item.revoked_at is None
    ]


@router.delete(
    "/sessions/{session_id}",
    status_code=204,
    operation_id="revokeSession",
    response_model=None,
)
async def revoke_session(
    session_id: str,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> Response:
    item = await session.get(UserSession, session_id)
    if item is None or str(item.user_id) != str(current_user.id):
        raise HTTPException(status_code=404, detail={"error": "not_found"})
    await revoke_session_tokens(session, session_id, reason="user_revoked")
    await session.commit()
    return Response(status_code=204)


@router.post(
    "/sessions/revoke-others",
    status_code=204,
    operation_id="revokeOtherSessions",
    response_model=None,
)
async def revoke_other_sessions(
    current_user: User = Depends(get_current_user),
    current_session: UserSession | None = Depends(get_current_session),
    session: AsyncSession = Depends(get_session),
) -> Response:
    result = await session.execute(
        select(UserSession).where(UserSession.user_id == current_user.id)
    )
    for item in result.scalars().all():
        if current_session and str(item.id) == str(current_session.id):
            continue
        await revoke_session_tokens(session, str(item.id), reason="revoke_others")
    await session.commit()
    return Response(status_code=204)

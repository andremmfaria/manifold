from __future__ import annotations

from datetime import UTC, datetime, timedelta

from fastapi import Cookie, Depends, Header, HTTPException, status
from jose import JWTError, jwt
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from manifold.database import get_session
from manifold.logging import session_id_var, user_id_var
from manifold.models.user import RefreshToken, User, UserSession
from manifold.security.encryption import EncryptionService

# Throttle window for bumping last_seen_at / idle_expires_at on every request.
# Any authenticated request within this window skips the DB write to avoid
# hammering the DB on high-frequency polling clients.
_BUMP_THROTTLE_SECONDS = 30


def _auth_error(detail: str = "unauthorized") -> HTTPException:
    return HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail={"error": detail})


async def _decode_access_token(token: str) -> dict:
    try:
        return jwt.decode(token, EncryptionService().jwt_signing_key, algorithms=["HS256"])
    except JWTError as exc:
        raise _auth_error() from exc


async def get_current_user_optional(
    session: AsyncSession = Depends(get_session),
    authorization: str | None = Header(default=None),
    access_token: str | None = Cookie(default=None),
) -> User | None:
    token = access_token
    if token is None and authorization and authorization.lower().startswith("bearer "):
        token = authorization.split(" ", 1)[1]
    if token is None:
        return None
    payload = await _decode_access_token(token)
    subject = payload.get("sub")
    if not isinstance(subject, str):
        raise _auth_error()
    user = await session.get(User, subject)
    if user is None or not user.is_active:
        raise _auth_error()
    user_id_var.set(str(user.id))

    sid = payload.get("sid")
    if isinstance(sid, str):
        await _enforce_idle_timeout(session, sid)

    return user


async def _enforce_idle_timeout(session: AsyncSession, sid: str) -> None:
    """Check and bump the idle expiry for the given session id.

    Imported lazily to avoid a circular import: session_settings imports deps,
    so deps must not import session_settings at module level.
    """
    from manifold.api.session_settings import get_idle_ttl_seconds  # noqa: PLC0415

    user_session = await session.get(UserSession, sid)
    if user_session is None or user_session.revoked_at is not None:
        raise _auth_error("session_revoked")

    now = datetime.now(UTC)
    idle_expires_at = user_session.idle_expires_at
    if idle_expires_at is not None:
        # Coerce naive timestamps stored by SQLite (no tz info) to UTC.
        if idle_expires_at.tzinfo is None:
            idle_expires_at = idle_expires_at.replace(tzinfo=UTC)
        if now > idle_expires_at:
            await revoke_session_tokens(session, sid, reason="idle_timeout")
            await session.commit()
            raise _auth_error("idle_timeout")

    # Throttled bump — skip if already bumped within the last 30 s.
    last_seen = user_session.last_seen_at
    if last_seen is not None and last_seen.tzinfo is None:
        last_seen = last_seen.replace(tzinfo=UTC)

    if last_seen is None or (now - last_seen) > timedelta(seconds=_BUMP_THROTTLE_SECONDS):
        ttl = await get_idle_ttl_seconds(session)
        user_session.last_seen_at = now
        user_session.idle_expires_at = now + timedelta(seconds=ttl)
        session.add(user_session)
        # Commit so the bump is durable: read-only endpoints don't commit
        # themselves, but activity tracking is a persistent side-effect.
        await session.commit()

    session_id_var.set(sid)


async def get_current_user(
    current_user: User | None = Depends(get_current_user_optional),
) -> User:
    if current_user is None:
        raise _auth_error()
    if current_user.must_change_password:
        raise HTTPException(status_code=403, detail={"error": "password_change_required"})
    return current_user


async def get_current_user_allow_password_change(
    current_user: User | None = Depends(get_current_user_optional),
) -> User:
    if current_user is None:
        raise _auth_error()
    return current_user


async def require_superadmin(current_user: User = Depends(get_current_user)) -> User:
    if current_user.role != "superadmin":
        raise HTTPException(status_code=403, detail={"error": "forbidden"})
    return current_user


async def get_current_session(
    session: AsyncSession = Depends(get_session),
    refresh_token: str | None = Cookie(default=None),
) -> UserSession | None:
    if refresh_token is None:
        return None
    token_hash = EncryptionService().hash_token(refresh_token)
    stmt = (
        select(UserSession)
        .join(RefreshToken, RefreshToken.session_id == UserSession.id)
        .where(RefreshToken.token_hash == token_hash)
    )
    result = await session.execute(stmt)
    current_session = result.scalar_one_or_none()
    if current_session is not None:
        session_id_var.set(str(current_session.id))
    return current_session


async def get_current_session_by_sid(
    session: AsyncSession = Depends(get_session),
    authorization: str | None = Header(default=None),
    access_token: str | None = Cookie(default=None),
) -> UserSession | None:
    """Load the UserSession identified by the ``sid`` claim in the current access token.

    Returns None if the token has no sid claim (legacy token).  Raises 401 if the
    sid is present but the session is missing or revoked — the idle check in
    get_current_user_optional already ran by the time this dep is resolved, so a
    revoked / expired session is caught there first.
    """
    token = access_token
    if token is None and authorization and authorization.lower().startswith("bearer "):
        token = authorization.split(" ", 1)[1]
    if token is None:
        return None
    try:
        payload = jwt.decode(token, EncryptionService().jwt_signing_key, algorithms=["HS256"])
    except JWTError:
        return None
    sid = payload.get("sid")
    if not isinstance(sid, str):
        return None
    user_session = await session.get(UserSession, sid)
    if user_session is None or user_session.revoked_at is not None:
        raise _auth_error("session_revoked")
    return user_session


async def revoke_session_tokens(
    session: AsyncSession,
    session_id: str,
    reason: str | None = None,
) -> None:
    now = datetime.now(UTC)
    current_session = await session.get(UserSession, session_id)
    if current_session is not None and current_session.revoked_at is None:
        current_session.revoked_at = now
        current_session.revoke_reason = reason
    await session.execute(
        update(RefreshToken)
        .where(
            RefreshToken.session_id == session_id,
            RefreshToken.revoked_at.is_(None),
        )
        .values(revoked_at=now)
    )

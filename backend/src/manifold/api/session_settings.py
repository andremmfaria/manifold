from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from manifold.api.deps import get_session, require_superadmin
from manifold.config import settings
from manifold.models.session_settings import InstanceSessionSettings
from manifold.models.user import User
from manifold.schemas.session_settings import SessionSettingsResponse, SessionSettingsUpdateRequest

router = APIRouter()


async def get_idle_ttl_seconds(session: AsyncSession) -> int:
    """Return the configured idle TTL, falling back to the config default."""
    row = await session.get(InstanceSessionSettings, "default")
    if row is None:
        return settings.session_idle_ttl_seconds
    return row.idle_ttl_seconds


@router.get("", operation_id="getSessionSettings", response_model=SessionSettingsResponse)
async def get_session_settings(
    current_user: User = Depends(require_superadmin),
    session: AsyncSession = Depends(get_session),
) -> SessionSettingsResponse:
    row = await session.get(InstanceSessionSettings, "default")
    if row is None:
        return SessionSettingsResponse(
            idle_ttl_seconds=settings.session_idle_ttl_seconds,
            updated_at=None,
        )
    return SessionSettingsResponse(
        idle_ttl_seconds=row.idle_ttl_seconds,
        updated_at=row.updated_at,
    )


@router.put("", operation_id="updateSessionSettings", response_model=SessionSettingsResponse)
async def update_session_settings(
    payload: SessionSettingsUpdateRequest,
    current_user: User = Depends(require_superadmin),
    session: AsyncSession = Depends(get_session),
) -> SessionSettingsResponse:
    row = await session.get(InstanceSessionSettings, "default")
    if row is None:
        row = InstanceSessionSettings(id="default", idle_ttl_seconds=payload.idle_ttl_seconds)
    else:
        row.idle_ttl_seconds = payload.idle_ttl_seconds
    session.add(row)
    await session.commit()
    await session.refresh(row)
    return SessionSettingsResponse(
        idle_ttl_seconds=row.idle_ttl_seconds,
        updated_at=row.updated_at,
    )


__all__ = ["get_idle_ttl_seconds", "router"]

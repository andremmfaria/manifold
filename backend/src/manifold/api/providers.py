from __future__ import annotations

from datetime import UTC, datetime
from urllib.parse import urlencode

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from manifold.api._crypto import parse_uuid, with_user_dek
from manifold.api.deps import get_current_user, get_session
from manifold.models.oauth_state import OAuthState
from manifold.models.provider_connection import ProviderConnection
from manifold.models.user import User
from manifold.providers.registry import register_all, registry
from manifold.providers.types import ProviderConnectionContext
from manifold.schemas.providers import ProviderCallbackResponse, ProviderTypeResponse

router = APIRouter()


@router.get("", operation_id="listProviders", response_model=list[ProviderTypeResponse])
async def list_providers(
    current_user: User = Depends(get_current_user),
) -> list[ProviderTypeResponse]:
    del current_user
    register_all()
    items = []
    for provider_type in registry.list_types():
        provider = registry.get(provider_type)
        items.append(
            ProviderTypeResponse(
                type=provider.provider_type,
                provider_type=provider.provider_type,
                display_name=provider.display_name,
                auth_kind=provider.auth_kind,
                supports_pending=provider.supports_pending,
                supports_direct_debits=provider.supports_direct_debits,
                supports_cards=provider.supports_cards,
                supports_standing_orders=provider.supports_standing_orders,
            )
        )
    return items


@router.get(
    "/{provider_type}/callback",
    operation_id="providerCallback",
    response_model=ProviderCallbackResponse,
)
async def provider_callback(
    provider_type: str,
    code: str = Query(...),
    state: str = Query(...),
    session: AsyncSession = Depends(get_session),
) -> ProviderCallbackResponse:
    register_all()
    provider = registry.get(provider_type)

    # Load only unencrypted columns first — display_name is EncryptedText and can only
    # be read inside a DEK context (established below via with_user_dek).
    state_result = await session.execute(
        select(
            OAuthState.__table__.c.id,
            OAuthState.__table__.c.state,
            OAuthState.__table__.c.provider_type,
            OAuthState.__table__.c.connection_id,
            OAuthState.__table__.c.user_id,
            OAuthState.__table__.c.expires_at,
        ).where(OAuthState.__table__.c.state == state)
    )
    state_row = state_result.one_or_none()
    if state_row is None:
        raise HTTPException(status_code=400, detail={"error": "invalid_state"})
    # SQLite core queries return naive datetimes; normalise to UTC-aware for comparison.
    expires_at = state_row.expires_at
    if expires_at.tzinfo is None:
        expires_at = expires_at.replace(tzinfo=UTC)
    if expires_at <= datetime.now(UTC):
        raise HTTPException(status_code=400, detail={"error": "invalid_state"})

    # Owner is read from oauth_state.user_id — set at authenticated oauth/start (or auth-url)
    # time. Never trust anything from the redirect beyond code/state.
    owner_user_id = state_row.user_id

    async def _callback() -> ProviderCallbackResponse:
        # Re-fetch the full OAuthState inside DEK context so display_name can be decrypted.
        oauth_state = await session.get(OAuthState, state_row.id)
        if oauth_state is None:
            raise HTTPException(status_code=400, detail={"error": "invalid_state"})

        if state_row.connection_id is None:
            # Branch A — first connect: CREATE a new ProviderConnection.
            context = ProviderConnectionContext(
                id="",
                user_id=str(owner_user_id),
                provider_type=state_row.provider_type,
                credentials={},
                config={"oauth_state": state_row.state},
            )
            token_payload = await provider.exchange_code(context, code, state)
            connection = ProviderConnection(
                user_id=owner_user_id,
                provider_type=state_row.provider_type,
                display_name=oauth_state.display_name,
                status="active",
                auth_status="connected",
                credentials_encrypted=token_payload,
                # Intentionally store empty config — the oauth_state token is deleted
                # after callback so stashing it in config would be stale.
                config={},
            )
            if token_payload.get("expires_at"):
                connection.consent_expires_at = datetime.fromisoformat(
                    str(token_payload["expires_at"]).replace("Z", "+00:00")
                )
            session.add(connection)
        else:
            # Branch B — re-auth: UPDATE the existing ProviderConnection.
            _existing = await session.get(ProviderConnection, parse_uuid(state_row.connection_id))
            if _existing is None:
                raise HTTPException(status_code=404, detail={"error": "not_found"})
            connection = _existing
            context = ProviderConnectionContext(
                id=str(connection.id),
                user_id=str(connection.user_id),
                provider_type=connection.provider_type,
                credentials=dict(connection.credentials_encrypted or {}),
                config=dict(connection.config or {}),
            )
            token_payload = await provider.exchange_code(context, code, state)
            connection.credentials_encrypted = token_payload
            if token_payload.get("expires_at"):
                connection.consent_expires_at = datetime.fromisoformat(
                    str(token_payload["expires_at"]).replace("Z", "+00:00")
                )
            connection.status = "active"
            connection.auth_status = "connected"

        await session.delete(oauth_state)
        await session.commit()
        await session.refresh(connection)
        return {
            "status": "connected",
            "redirect": "/connections/" + str(connection.id) + "?" + urlencode({"connected": "1"}),
        }

    return await with_user_dek(session, owner_user_id, _callback)

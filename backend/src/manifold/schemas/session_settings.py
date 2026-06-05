from __future__ import annotations

from datetime import datetime

from pydantic import Field

from manifold.schemas.common import SchemaModel


class SessionSettingsResponse(SchemaModel):
    idle_ttl_seconds: int
    updated_at: datetime | None


class SessionSettingsUpdateRequest(SchemaModel):
    idle_ttl_seconds: int = Field(ge=600, le=28800)


__all__ = ["SessionSettingsResponse", "SessionSettingsUpdateRequest"]

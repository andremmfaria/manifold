from __future__ import annotations

from datetime import datetime

from pydantic import BaseModel


class LoginRequest(BaseModel):
    username: str
    password: str


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    expires_in: int
    idle_expires_at: datetime | None = None
    # Remaining seconds until idle expiry, computed server-side. Clients anchor their
    # countdown to their OWN clock (now + this) rather than comparing the absolute
    # idle_expires_at against their local clock — the latter breaks under client/server
    # clock skew and causes immediate logout.
    idle_expires_in_seconds: int | None = None
    idle_ttl_seconds: int | None = None


class MeResponse(BaseModel):
    id: str
    username: str
    role: str
    mustChangePassword: bool
    first_name: str | None = None
    last_name: str | None = None
    idle_expires_at: datetime | None = None
    idle_expires_in_seconds: int | None = None
    idle_ttl_seconds: int | None = None


class ChangePasswordRequest(BaseModel):
    current_password: str
    new_password: str


class SessionResponse(BaseModel):
    id: str
    device_label: str | None = None
    user_agent: str | None = None
    ip_first: str | None = None
    ip_last: str | None = None
    last_seen_at: str
    created_at: str
    revoked_at: str | None = None
    is_current: bool = False


class HeartbeatResponse(BaseModel):
    idle_expires_at: datetime
    idle_expires_in_seconds: int
    idle_ttl_seconds: int

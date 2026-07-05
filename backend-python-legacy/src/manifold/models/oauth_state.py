from __future__ import annotations

from datetime import UTC, datetime

from sqlalchemy import DateTime, ForeignKey, Text
from sqlalchemy.orm import Mapped, mapped_column

from manifold.models.base import Base, UUIDPrimaryKeyMixin
from manifold.security.types import EncryptedText


class OAuthState(UUIDPrimaryKeyMixin, Base):
    __tablename__ = "oauth_states"

    state: Mapped[str] = mapped_column(Text, unique=True, nullable=False)
    provider_type: Mapped[str] = mapped_column(Text, nullable=False)
    # NULL = first-connect (no connection row yet); set = re-auth of existing connection.
    connection_id: Mapped[str | None] = mapped_column(
        ForeignKey("provider_connections.id", ondelete="CASCADE"), nullable=True, index=True
    )
    # Owner of the (future) connection — required when connection_id is NULL because
    # there is no connection row to derive user_id from.
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id"), nullable=False, index=True)
    # Carries the user-supplied display name through to the callback. Encrypted to match
    # the connection column it will populate; only ever read inside a DEK context.
    display_name: Mapped[str | None] = mapped_column(EncryptedText(), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(UTC), nullable=False
    )
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


__all__ = ["OAuthState"]

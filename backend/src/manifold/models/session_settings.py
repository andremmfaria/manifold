from __future__ import annotations

from sqlalchemy import Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from manifold.models.base import Base, TimestampMixin


class InstanceSessionSettings(TimestampMixin, Base):
    __tablename__ = "instance_session_settings"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default="default")
    idle_ttl_seconds: Mapped[int] = mapped_column(Integer, nullable=False, default=900)


__all__ = ["InstanceSessionSettings"]

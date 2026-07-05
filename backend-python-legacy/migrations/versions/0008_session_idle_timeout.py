"""Session idle timeout

Adds:
  instance_session_settings — per-instance idle TTL configuration
  user_sessions.idle_expires_at — per-session idle expiry timestamp (backfilled)

Revision ID: 0008_session_idle_timeout
Revises: 0007_email_subsystem
Create Date: 2026-06-04
"""

from datetime import UTC, datetime, timedelta

import sqlalchemy as sa
from alembic import op

revision = "0008_session_idle_timeout"
down_revision = "0007_email_subsystem"
branch_labels = None
depends_on = None

# Default TTL used for the backfill of existing sessions (15 minutes).
_DEFAULT_TTL_SECONDS = 900


def upgrade() -> None:
    # ── instance_session_settings ───────────────────────────────────────────
    # Singleton row (id="default") holding the instance-wide idle TTL.
    op.create_table(
        "instance_session_settings",
        sa.Column("id", sa.String(length=36), primary_key=True, nullable=False),
        sa.Column(
            "idle_ttl_seconds",
            sa.Integer(),
            nullable=False,
            server_default=str(_DEFAULT_TTL_SECONDS),
        ),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )

    # ── user_sessions.idle_expires_at ───────────────────────────────────────
    # Nullable so the column can be added without rewriting every existing row
    # immediately; we backfill below.
    op.add_column(
        "user_sessions",
        sa.Column("idle_expires_at", sa.DateTime(timezone=True), nullable=True),
    )

    # Backfill: set idle_expires_at = last_seen_at + default TTL for each row.
    # Done in Python to remain DB-agnostic (SQLite datetime arithmetic differs
    # from PostgreSQL/MariaDB interval syntax).
    conn = op.get_bind()
    rows = conn.execute(
        sa.text(
            "SELECT id, last_seen_at, created_at FROM user_sessions WHERE idle_expires_at IS NULL"
        )
    ).fetchall()
    delta = timedelta(seconds=_DEFAULT_TTL_SECONDS)
    for row in rows:
        raw = row[1] or row[2]
        if raw is None:
            base = datetime.now(UTC)
        elif isinstance(raw, datetime):
            base = raw if raw.tzinfo is not None else raw.replace(tzinfo=UTC)
        else:
            # SQLite returns strings in ISO format
            base = datetime.fromisoformat(str(raw).replace(" ", "T"))
            if base.tzinfo is None:
                base = base.replace(tzinfo=UTC)
        expires_at = base + delta
        conn.execute(
            sa.text("UPDATE user_sessions SET idle_expires_at = :ts WHERE id = :sid"),
            {"ts": expires_at.isoformat(), "sid": row[0]},
        )


def downgrade() -> None:
    op.drop_column("user_sessions", "idle_expires_at")
    op.drop_table("instance_session_settings")

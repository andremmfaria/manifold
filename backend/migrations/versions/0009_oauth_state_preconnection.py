"""OAuthState pre-connection: nullable connection_id, add user_id + display_name

Revision ID: 0009_oauth_state_preconnection
Revises: 0008_session_idle_timeout
Create Date: 2026-06-04

Changes:
  oauth_states.connection_id  → nullable=True  (NULL = first-connect, not-NULL = re-auth)
  oauth_states.user_id        → new NOT NULL FK → users.id
  oauth_states.display_name   → new nullable Text (EncryptedText stored as blob; Text here
                                 mirrors how provider_connections.display_name was added in 0002)
"""

import sqlalchemy as sa
from alembic import op

revision = "0009_oauth_state_preconnection"
down_revision = "0008_session_idle_timeout"
branch_labels = None
depends_on = None


def upgrade() -> None:
    conn = op.get_bind()

    # 1. Pre-delete orphaned oauth_states whose connection no longer exists
    #    (in-flight states are short-lived ≤10 min; stragglers would fail the NOT NULL backfill).
    conn.execute(
        sa.text(
            "DELETE FROM oauth_states "
            "WHERE connection_id IS NULL "
            "   OR connection_id NOT IN (SELECT id FROM provider_connections)"
        )
    )

    # 2. Add user_id as nullable first so existing rows don't violate NOT NULL.
    with op.batch_alter_table("oauth_states") as batch_op:
        batch_op.add_column(sa.Column("user_id", sa.String(length=36), nullable=True))

    # 3. Backfill user_id from the related provider_connection.
    conn.execute(
        sa.text(
            "UPDATE oauth_states "
            "SET user_id = ("
            "  SELECT user_id FROM provider_connections "
            "  WHERE provider_connections.id = oauth_states.connection_id"
            ")"
        )
    )

    # 4. Tighten user_id to NOT NULL + add FK + index, relax connection_id to nullable,
    #    and add display_name.  All done in one batch_alter_table pass (SQLite rebuilds
    #    the table once, not once per operation).
    with op.batch_alter_table("oauth_states") as batch_op:
        batch_op.alter_column(
            "user_id",
            existing_type=sa.String(length=36),
            nullable=False,
        )
        batch_op.create_foreign_key(
            "fk_oauth_states_user_id",
            "users",
            ["user_id"],
            ["id"],
        )
        batch_op.create_index("ix_oauth_states_user_id", ["user_id"])
        # Relax connection_id nullability (existing FK + its index are preserved).
        batch_op.alter_column(
            "connection_id",
            existing_type=sa.String(length=36),
            nullable=True,
        )
        # display_name stored as LargeBinary (EncryptedText impl) — Text here is the
        # logical column type; the ORM layer handles the blob encoding.
        batch_op.add_column(sa.Column("display_name", sa.LargeBinary(), nullable=True))


def downgrade() -> None:
    # Pre-delete any first-connect rows (connection_id IS NULL) — they would violate
    # the NOT NULL constraint being restored.
    conn = op.get_bind()
    conn.execute(sa.text("DELETE FROM oauth_states WHERE connection_id IS NULL"))

    with op.batch_alter_table("oauth_states") as batch_op:
        batch_op.drop_column("display_name")
        batch_op.drop_index("ix_oauth_states_user_id")
        batch_op.drop_constraint("fk_oauth_states_user_id", type_="foreignkey")
        batch_op.drop_column("user_id")
        # Restore connection_id NOT NULL.
        batch_op.alter_column(
            "connection_id",
            existing_type=sa.String(length=36),
            nullable=False,
        )

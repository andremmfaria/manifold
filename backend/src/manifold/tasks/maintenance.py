from manifold.config import settings
from manifold.tasks.broker import broker


@broker.task(
    queue="sync",
    schedule=[{"cron": settings.recurrence_detect_cron}],
)
async def detect_recurrence() -> None:
    from manifold.database import db_session
    from manifold.domain.recurrence import RecurrenceDetector

    async with db_session() as session:
        detector = RecurrenceDetector(session)
        await detector.detect_for_all_users()


@broker.task(
    task_name="run_data_retention_jobs",
    queue="maintenance",
    schedule=[{"cron": settings.cleanup_cron}],
)
async def run_data_retention_jobs() -> dict[str, int]:
    """Delete old records according to configured retention windows.
    Returns dict of {table_name: rows_deleted}."""
    from datetime import UTC, datetime, timedelta

    from sqlalchemy import delete, select

    from manifold.database import db_session
    from manifold.models.alarm import AlarmEvaluationResult
    from manifold.models.event import Event
    from manifold.models.notification_delivery import NotificationDelivery
    from manifold.models.oauth_state import OAuthState
    from manifold.models.sync_run import SyncRun

    results: dict[str, int] = {}
    now = datetime.now(UTC)

    async with db_session() as session:
        if settings.sync_run_retention_days > 0:
            cutoff = now - timedelta(days=settings.sync_run_retention_days)
            result = await session.execute(
                delete(SyncRun).where(
                    SyncRun.created_at < cutoff,
                    SyncRun.status != "in_progress",
                )
            )
            results["sync_runs"] = result.rowcount or 0
            await session.commit()

        if settings.notification_delivery_retention_days > 0:
            cutoff = now - timedelta(days=settings.notification_delivery_retention_days)
            result = await session.execute(
                delete(NotificationDelivery).where(NotificationDelivery.created_at < cutoff)
            )
            results["notification_deliveries"] = result.rowcount or 0
            await session.commit()

        if settings.alarm_evaluation_retention_days > 0:
            cutoff = now - timedelta(days=settings.alarm_evaluation_retention_days)
            result = await session.execute(
                delete(AlarmEvaluationResult).where(AlarmEvaluationResult.created_at < cutoff)
            )
            results["alarm_evaluation_results"] = result.rowcount or 0
            await session.commit()

        if settings.event_retention_days > 0:
            cutoff = now - timedelta(days=settings.event_retention_days)
            result = await session.execute(
                delete(Event).where(
                    Event.source_type == "predicted",
                    Event.recorded_at < cutoff,
                )
            )
            results["predicted_events"] = result.rowcount or 0
            await session.commit()

        # Abandoned first-connect OAuth states: connection_id IS NULL means the user
        # started an OAuth flow via POST /connections/oauth/start but never completed
        # consent. Under the new invariant no connection row is created until callback
        # succeeds, so only the OAuthState row needs to be purged. Re-auth states
        # (connection_id IS NOT NULL) are left alone — they point at real connections.
        abandoned_result = await session.execute(
            select(OAuthState.id).where(
                OAuthState.connection_id.is_(None),
                OAuthState.expires_at < now,
            )
        )
        abandoned_state_ids = list(abandoned_result.scalars().unique().all())
        if abandoned_state_ids:
            await session.execute(delete(OAuthState).where(OAuthState.id.in_(abandoned_state_ids)))
            await session.commit()
        results["abandoned_oauth_states"] = len(abandoned_state_ids)

    return results

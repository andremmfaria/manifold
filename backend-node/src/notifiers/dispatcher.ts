import type { EntityManager } from "@mikro-orm/core";

import { withUserDek } from "../auth/dek.js";
import {
  AlarmDefinition,
  AlarmFiringEvent,
  AlarmNotifierAssignment,
  NotificationDelivery,
  NotifierConfig,
} from "../entities/alarms.js";
import { User } from "../entities/users.js";
import { registerAllNotifiers, registry } from "./registry.js";
import { makeNotificationPayload } from "./types.js";
import type { Notifier, NotificationPayload, NotificationType } from "./types.js";

/**
 * Node port of `manifold.notifiers.dispatcher.NotifierDispatcher`. `MAX_ATTEMPTS`/
 * `BACKOFF_BASE_SECONDS` are exact -- the dispatcher owns ALL retries for a single delivery
 * attempt-loop; BullMQ job options for the two jobs that invoke this (`dispatch_alarm_notifications`/
 * `dispatch_system_notification`, `jobs/`) set `attempts: 1` so BullMQ never retries on top of this
 * loop (plan C-7 -- a forced-failure test must see at most 3 total delivery attempts, not 9).
 *
 * `system_notifier_id` is passed in via the constructor rather than read from `process.env`
 * directly, matching this codebase's convention elsewhere (`auth/dek.ts`'s `secretKey` param,
 * `providers/truelayer/auth.ts`'s settings object) of keeping env-var reads at the composition
 * root, not scattered through domain-ish modules.
 */
export class NotifierDispatcher {
  static readonly MAX_ATTEMPTS = 3;
  static readonly BACKOFF_BASE_SECONDS = 30;

  constructor(
    private readonly em: EntityManager,
    private readonly options: { secretKey: string; systemNotifierId?: string },
  ) {
    registerAllNotifiers();
  }

  async dispatchForFiringEvent(alarmFiringEventId: string): Promise<void> {
    const em = this.em;
    const eventRow = (await em
      .getConnection()
      .execute("select alarm_id from alarm_firing_events where id = ?", [
        alarmFiringEventId,
      ])) as Array<{ alarm_id: string }>;
    const alarmId = eventRow[0]?.alarm_id;
    if (alarmId === undefined) {
      return;
    }
    const alarmRow = (await em
      .getConnection()
      .execute("select user_id from alarm_definitions where id = ?", [alarmId])) as Array<{
      user_id: string;
    }>;
    const ownerUserId = alarmRow[0]?.user_id;
    if (ownerUserId === undefined) {
      return;
    }

    await withUserDek(em, ownerUserId, this.options.secretKey, async (ownerEm) => {
      const event = await ownerEm.findOne(AlarmFiringEvent, { id: alarmFiringEventId });
      const alarm = await ownerEm.findOne(AlarmDefinition, { id: alarmId });
      if (event === null || alarm === null) {
        return;
      }

      const assignments = await ownerEm.find(
        AlarmNotifierAssignment,
        { alarm: alarm.id },
        { orderBy: { createdAt: "asc" } },
      );
      const notifierIds = assignments.map((a) => String(a.notifier.id));
      if (this.options.systemNotifierId) {
        notifierIds.push(this.options.systemNotifierId);
      } else {
        console.warn("notifiers.system_notifier_missing", { alarmFiringEventId });
      }

      const payload = this.buildAlarmPayload(alarm, event);
      let delivered = 0;
      for (const notifierId of dedupe(notifierIds)) {
        const sent = await this.dispatchToNotifierId(notifierId, payload, {
          alarmFiringEventId,
        });
        if (sent) delivered += 1;
      }
      event.notificationsSent = delivered;
      await ownerEm.flush();
    });
  }

  async dispatchSystemNotification(params: {
    notificationType: NotificationType;
    notifierIds: string[];
    notifierOwnerUserId: string;
    affectedUserId: string;
    payload: NotificationPayload;
  }): Promise<void> {
    const targetIds = dedupe(params.notifierIds.map(String));
    if (params.notificationType === "system_event" && this.options.systemNotifierId) {
      targetIds.push(this.options.systemNotifierId);
    } else if (params.notificationType === "system_event" && !this.options.systemNotifierId) {
      console.warn("notifiers.system_notifier_missing", { affectedUserId: params.affectedUserId });
    }
    if (targetIds.length === 0) {
      return;
    }

    for (const notifierId of dedupe(targetIds)) {
      await this.dispatchToNotifierId(notifierId, params.payload, {
        deliveryUserId: params.notifierOwnerUserId,
      });
    }
  }

  async dispatchTest(notifierId: string, ownerUserId: string): Promise<{ delivered: boolean }> {
    return withUserDek(this.em, ownerUserId, this.options.secretKey, async (ownerEm) => {
      const notifierConfig = await ownerEm.findOne(NotifierConfig, { id: notifierId });
      if (notifierConfig === null || !notifierConfig.isEnabled) {
        return { delivered: false };
      }
      let notifier: Notifier;
      try {
        notifier = registry.get(notifierConfig.type);
      } catch {
        return { delivered: false };
      }
      const delivered = await this.dispatchWithRetry(
        ownerEm,
        notifier,
        makeNotificationPayload({
          type: "test",
          subject: "Manifold notifier test",
          body: "This is a test notification from Manifold.",
          metadata: { triggered_at: new Date().toISOString() },
        }),
        (notifierConfig.config as Record<string, unknown>) ?? {},
        {
          notifierId: String(notifierConfig.id),
          deliveryUserId: String(notifierConfig.user.id),
          maxAttempts: 1,
        },
      );
      return { delivered };
    });
  }

  private async dispatchToNotifierId(
    notifierId: string,
    payload: NotificationPayload,
    opts: { alarmFiringEventId?: string; deliveryUserId?: string } = {},
  ): Promise<boolean> {
    const ownerRow = (await this.em
      .getConnection()
      .execute("select user_id from notifier_configs where id = ?", [notifierId])) as Array<{
      user_id: string;
    }>;
    const notifierOwnerUserId = ownerRow[0]?.user_id;
    if (notifierOwnerUserId === undefined) {
      console.warn("notifiers.notifier_missing", { notifierId });
      return false;
    }

    return withUserDek(this.em, notifierOwnerUserId, this.options.secretKey, async (ownerEm) => {
      const notifierConfig = await ownerEm.findOne(NotifierConfig, { id: notifierId });
      if (notifierConfig === null || !notifierConfig.isEnabled) {
        return false;
      }
      let notifier: Notifier;
      try {
        notifier = registry.get(notifierConfig.type);
      } catch {
        console.warn("notifiers.type_unregistered", {
          notifierId,
          notifierType: notifierConfig.type,
        });
        return false;
      }
      return this.dispatchWithRetry(
        ownerEm,
        notifier,
        payload,
        (notifierConfig.config as Record<string, unknown>) ?? {},
        {
          notifierId: String(notifierConfig.id),
          deliveryUserId: opts.deliveryUserId ?? String(notifierConfig.user.id),
          alarmFiringEventId: opts.alarmFiringEventId,
        },
      );
    });
  }

  private async dispatchWithRetry(
    em: EntityManager,
    notifier: Notifier,
    payload: NotificationPayload,
    config: Record<string, unknown>,
    opts: {
      deliveryUserId?: string;
      alarmFiringEventId?: string;
      notifierId?: string;
      maxAttempts?: number;
    } = {},
  ): Promise<boolean> {
    const errors = notifier.validateConfig(config);
    const now = new Date();
    const delivery = em.create(NotificationDelivery, {
      alarmFiringEvent: opts.alarmFiringEventId
        ? em.getReference(AlarmFiringEvent, opts.alarmFiringEventId)
        : null,
      notifier: opts.notifierId ? em.getReference(NotifierConfig, opts.notifierId) : null,
      user: opts.deliveryUserId ? em.getReference(User, opts.deliveryUserId) : null,
      notificationType: payload.type,
      status: "pending",
      attemptCount: 0,
      firstAttemptedAt: now,
    });
    await em.flush();

    const deliveryPayload: NotificationPayload = {
      ...payload,
      metadata: {
        ...payload.metadata,
        delivery_id: String(delivery.id),
        triggered_at: payload.metadata.triggered_at ?? now.toISOString(),
      },
    };
    const prepared = notifier.prepare(deliveryPayload, config);
    delivery.renderedSubject = prepared.subject;
    delivery.renderedBody = prepared.body;
    delivery.requestPayload = prepared.requestPayload;

    if (errors.length > 0) {
      delivery.status = "failed";
      delivery.lastAttemptedAt = now;
      delivery.errorMessage = errors.join(",");
      delivery.responseDetail = { validation_errors: errors };
      await em.flush();
      return false;
    }

    const attempts = opts.maxAttempts ?? NotifierDispatcher.MAX_ATTEMPTS;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      const attemptTime = new Date();
      delivery.attemptCount = attempt;
      delivery.lastAttemptedAt = attemptTime;
      if (attempt === 1) {
        delivery.firstAttemptedAt = attemptTime;
      }
      try {
        let sendConfig = config;
        if (notifier.notifierType === "email") {
          sendConfig = {
            ...config,
            _em: em,
            _userId: opts.deliveryUserId ?? null,
            _secretKey: this.options.secretKey,
          };
        }
        const delivered = await notifier.send(deliveryPayload, sendConfig);
        if (delivered) {
          delivery.status = "delivered";
          delivery.deliveredAt = new Date();
          delivery.responseDetail = { delivered: true, attempt };
          await em.flush();
          return true;
        }
        delivery.status = "failed";
        delivery.errorMessage = "delivery_failed";
        delivery.responseDetail = { delivered: false, attempt };
      } catch (exc) {
        delivery.status = "failed";
        delivery.errorMessage = exc instanceof Error ? exc.message : String(exc);
        delivery.responseDetail = {
          attempt,
          error_type: exc instanceof Error ? exc.constructor.name : "Error",
          error: exc instanceof Error ? exc.message : String(exc),
        };
      }
      await em.flush();
      if (attempt < attempts) {
        await sleep(NotifierDispatcher.BACKOFF_BASE_SECONDS * 1000 * 2 ** (attempt - 1));
      }
    }
    return false;
  }

  private buildAlarmPayload(alarm: AlarmDefinition, event: AlarmFiringEvent): NotificationPayload {
    const isResolved = event.resolvedAt !== null && event.resolvedAt !== undefined;
    const type: NotificationType = isResolved ? "alarm_resolved" : "alarm_firing";
    const subject = isResolved ? `Alarm resolved: ${alarm.name}` : `Alarm firing: ${alarm.name}`;
    const body = isResolved
      ? "The alarm condition is no longer met."
      : (event.explanation ?? "Alarm condition met.");
    return makeNotificationPayload({
      type,
      subject,
      body,
      alarmId: String(alarm.id),
      explanation: event.explanation ?? null,
      metadata: {
        alarm_name: alarm.name,
        alarm_explanation: event.explanation ?? null,
        fired_at: event.firedAt ? event.firedAt.toISOString() : null,
        resolved_at: event.resolvedAt ? event.resolvedAt.toISOString() : null,
        condition_snapshot: event.conditionSnapshot,
        context_snapshot: event.contextSnapshot,
      },
    });
  }
}

function dedupe(ids: string[]): string[] {
  return [...new Set(ids)];
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

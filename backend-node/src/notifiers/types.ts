/**
 * Node port of `manifold.notifiers.base` (`NotificationType`/`NotificationPayload`/
 * `PreparedNotification`/`BaseNotifier`). `NotificationPayload` is a plain interface plus a
 * `makeNotificationPayload` constructor (rather than a class with `__post_init__`) since nothing
 * downstream needs a class identity -- the Python `__post_init__`'s only real behavior (coercing a
 * bare string `type` into the enum, defaulting `metadata` to `{}`) is folded into the constructor.
 */
export type NotificationType =
  "alarm_firing" | "alarm_resolved" | "system_event" | "informational" | "test";

export interface NotificationPayload {
  type: NotificationType;
  subject: string;
  body: string;
  alarmId?: string | null;
  explanation?: string | null;
  metadata: Record<string, unknown>;
}

export function makeNotificationPayload(input: {
  type: NotificationType;
  subject: string;
  body: string;
  alarmId?: string | null;
  explanation?: string | null;
  metadata?: Record<string, unknown>;
}): NotificationPayload {
  return {
    type: input.type,
    subject: input.subject,
    body: input.body,
    alarmId: input.alarmId ?? null,
    explanation: input.explanation ?? null,
    metadata: input.metadata ?? {},
  };
}

export interface PreparedNotification {
  subject: string;
  body: string;
  requestPayload: Record<string, unknown>;
}

/**
 * Node port of `BaseNotifier`. `prepare`/`buildRequestPayload` have default implementations
 * (Python's base-class method bodies) baked into `AbstractNotifier` below; `send`/`test`/
 * `validateConfig` remain abstract, exactly like Python's `@abstractmethod` trio.
 */
export interface Notifier {
  readonly notifierType: string;
  prepare(payload: NotificationPayload, config: Record<string, unknown>): PreparedNotification;
  buildRequestPayload(
    payload: NotificationPayload,
    config: Record<string, unknown>,
    subject: string,
    body: string,
  ): Record<string, unknown>;
  send(payload: NotificationPayload, config: Record<string, unknown>): Promise<boolean>;
  test(config: Record<string, unknown>): Promise<boolean>;
  validateConfig(config: Record<string, unknown>): string[];
}

export abstract class AbstractNotifier implements Notifier {
  abstract readonly notifierType: string;

  prepare(payload: NotificationPayload, config: Record<string, unknown>): PreparedNotification {
    return {
      subject: payload.subject,
      body: payload.body,
      requestPayload: this.buildRequestPayload(payload, config, payload.subject, payload.body),
    };
  }

  buildRequestPayload(
    payload: NotificationPayload,
    _config: Record<string, unknown>,
    subject: string,
    body: string,
  ): Record<string, unknown> {
    return {
      type: payload.type,
      subject,
      body,
      metadata: { ...payload.metadata },
    };
  }

  abstract send(payload: NotificationPayload, config: Record<string, unknown>): Promise<boolean>;

  async test(config: Record<string, unknown>): Promise<boolean> {
    return this.send(
      makeNotificationPayload({
        type: "test",
        subject: "Manifold notifier test",
        body: "This is a test notification from Manifold.",
      }),
      config,
    );
  }

  abstract validateConfig(config: Record<string, unknown>): string[];
}

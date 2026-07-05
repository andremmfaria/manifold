import { AbstractNotifier } from "./types.js";
import { renderWebhookAlarmFiringTemplate } from "./templates.js";
import type { NotificationPayload, PreparedNotification } from "./types.js";

/** Node port of `manifold.notifiers.webhook.WebhookNotifier`. */
export class WebhookNotifier extends AbstractNotifier {
  readonly notifierType = "webhook";

  override prepare(
    payload: NotificationPayload,
    config: Record<string, unknown>,
  ): PreparedNotification {
    const subject = payload.subject;
    let body = payload.body;
    const requestPayload = this.buildRequestPayload(payload, config, subject, body);

    if (payload.type === "alarm_firing") {
      const rendered = renderWebhookAlarmFiringTemplate({
        alarmId: payload.alarmId,
        alarmName: String(payload.metadata.alarm_name ?? payload.subject),
        alarmExplanation: String(
          payload.explanation ?? payload.metadata.alarm_explanation ?? payload.body,
        ),
        firedAt: payload.metadata.fired_at as string | undefined,
        deliveryId: payload.metadata.delivery_id as string | undefined,
      });
      body = rendered;
      requestPayload.body = body;
      Object.assign(requestPayload, JSON.parse(rendered));
    }

    return { subject, body, requestPayload };
  }

  override buildRequestPayload(
    payload: NotificationPayload,
    _config: Record<string, unknown>,
    subject: string,
    body: string,
  ): Record<string, unknown> {
    return {
      event_type: payload.type,
      subject,
      body,
      metadata: { ...payload.metadata },
      triggered_at: payload.metadata.triggered_at ?? new Date().toISOString(),
      alarm_id: payload.alarmId ?? null,
    };
  }

  async send(payload: NotificationPayload, config: Record<string, unknown>): Promise<boolean> {
    const prepared = this.prepare(payload, config);
    const method = String(config.method ?? "POST").toUpperCase();
    const response = await fetch(String(config.url), {
      method,
      headers: {
        "content-type": "application/json",
        ...((config.headers as Record<string, string>) ?? {}),
      },
      body: JSON.stringify(prepared.requestPayload),
    });
    return response.status >= 200 && response.status < 300;
  }

  validateConfig(config: Record<string, unknown>): string[] {
    return config.url ? [] : ["missing_url"];
  }
}

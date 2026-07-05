import { AbstractNotifier } from "./types.js";
import { buildSlackAlarmFiringPayload } from "./templates.js";
import type { NotificationPayload, PreparedNotification } from "./types.js";

/**
 * Node port of `manifold.notifiers.slack.SlackNotifier`. Python renders the alarm_firing template
 * then unconditionally `json.loads(body)`s it (falling back to `{"text": payload.body}` on any
 * parse failure) for every notification type -- since only the alarm_firing template renders JSON
 * and every other type's `body` is plain text (which `json.loads` almost never accepts), this port
 * branches on `payload.type` directly instead of attempt-then-catch, which is behaviorally
 * equivalent for every payload this codebase actually produces.
 */
export class SlackNotifier extends AbstractNotifier {
  readonly notifierType = "slack";

  override prepare(
    payload: NotificationPayload,
    config: Record<string, unknown>,
  ): PreparedNotification {
    let requestPayload: Record<string, unknown>;
    let body = payload.body;

    if (payload.type === "alarm_firing") {
      requestPayload = buildSlackAlarmFiringPayload({
        alarmId: payload.alarmId,
        alarmName: String(payload.metadata.alarm_name ?? payload.subject),
        alarmExplanation: String(
          payload.explanation ?? payload.metadata.alarm_explanation ?? payload.body,
        ),
        firedAt: payload.metadata.fired_at as string | undefined,
        deliveryId: payload.metadata.delivery_id as string | undefined,
      });
      body = JSON.stringify(requestPayload);
    } else {
      requestPayload = { text: payload.body };
    }
    if (config.channel) {
      requestPayload.channel = config.channel;
    }
    return { subject: payload.subject, body, requestPayload };
  }

  async send(payload: NotificationPayload, config: Record<string, unknown>): Promise<boolean> {
    const prepared = this.prepare(payload, config);
    try {
      const response = await fetch(String(config.webhook_url), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(prepared.requestPayload),
      });
      return response.status >= 200 && response.status < 300;
    } catch {
      return false;
    }
  }

  validateConfig(config: Record<string, unknown>): string[] {
    return config.webhook_url ? [] : ["missing_webhook_url"];
  }
}

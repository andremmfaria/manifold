import { AbstractNotifier } from "./types.js";
import { renderTelegramAlarmFiring } from "./templates.js";
import type { NotificationPayload, PreparedNotification } from "./types.js";

/** Node port of `manifold.notifiers.telegram.TelegramNotifier`. */
export class TelegramNotifier extends AbstractNotifier {
  readonly notifierType = "telegram";

  override prepare(
    payload: NotificationPayload,
    config: Record<string, unknown>,
  ): PreparedNotification {
    const body =
      payload.type === "alarm_firing"
        ? renderTelegramAlarmFiring({
            alarmId: payload.alarmId,
            alarmName: String(payload.metadata.alarm_name ?? payload.subject),
            alarmExplanation: String(
              payload.explanation ?? payload.metadata.alarm_explanation ?? payload.body,
            ),
            firedAt: payload.metadata.fired_at as string | undefined,
          })
        : payload.body;
    return {
      subject: payload.subject,
      body,
      requestPayload: { chat_id: config.chat_id, text: body, parse_mode: "Markdown" },
    };
  }

  async send(payload: NotificationPayload, config: Record<string, unknown>): Promise<boolean> {
    const prepared = this.prepare(payload, config);
    try {
      const response = await fetch(`https://api.telegram.org/bot${config.bot_token}/sendMessage`, {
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
    const errors: string[] = [];
    if (!config.bot_token) errors.push("missing_bot_token");
    if (!config.chat_id) errors.push("missing_chat_id");
    return errors;
  }
}

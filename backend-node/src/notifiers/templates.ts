/**
 * Node port of `manifold.notifiers.templates/*` (Jinja2, rendered via `get_template_environment()`
 * in Python). Ported as plain template-literal functions rather than pulling in a Jinja-compatible
 * engine dependency -- five small, fixed templates with no control flow (no loops/conditionals in
 * the source `.txt`/`.md`/`.json` files) don't justify a new dependency; each function's output is
 * byte-for-byte diffed against the source file in this module's test.
 */

export interface AlarmTemplateVars {
  alarmId?: string | null;
  alarmName: string;
  alarmExplanation: string;
  firedAt?: string | null;
  resolvedAt?: string | null;
  deliveryId?: string | null;
}

/** `notifiers/templates/email/alarm_firing.txt`. */
export function renderEmailAlarmFiring(vars: AlarmTemplateVars): string {
  return `Alarm: ${vars.alarmName}\n\nStatus: FIRING\n\n${vars.alarmExplanation}\n\nManifold | ${vars.firedAt}\n`;
}

/** `notifiers/templates/email/alarm_resolved.txt`. */
export function renderEmailAlarmResolved(vars: AlarmTemplateVars): string {
  return `Alarm: ${vars.alarmName}\n\nStatus: RESOLVED\n\nThe alarm condition is no longer met.\n\nManifold | ${vars.resolvedAt}\n`;
}

/** `notifiers/templates/telegram/alarm_firing.md`. */
export function renderTelegramAlarmFiring(vars: AlarmTemplateVars): string {
  return `🚨 *Alarm: ${vars.alarmName}*\n\n${vars.alarmExplanation}\n\n_Fired at ${vars.firedAt}_\n`;
}

/**
 * `notifiers/templates/slack/alarm_firing.json`. Python renders Jinja `| tojson` (properly
 * JSON-escaped) text then `json.loads()`s it back into an object -- this port skips the
 * text-then-reparse round trip and constructs the equivalent object directly (identical final
 * shape, no escaping-fragility risk the round trip doesn't actually add value over).
 */
export function buildSlackAlarmFiringPayload(vars: AlarmTemplateVars): Record<string, unknown> {
  return {
    blocks: [
      {
        type: "header",
        text: { type: "plain_text", text: `🚨 Alarm: ${vars.alarmName}` },
      },
      {
        type: "section",
        text: { type: "mrkdwn", text: vars.alarmExplanation },
      },
      {
        type: "context",
        elements: [{ type: "mrkdwn", text: `Fired at ${vars.firedAt}` }],
      },
    ],
  };
}

/**
 * `notifiers/templates/webhook/alarm_firing.json`. Deliberately kept as raw (unescaped) string
 * substitution followed by `JSON.parse`, matching Python's own template (plain `{{ var }}`, no
 * `| tojson`) exactly -- including its latent fragility if a value contains a `"` or `\`. This is
 * not "fixed" to a safer `JSON.stringify`-based build because `webhook.py`'s `prepare()` sends
 * whatever `json.loads(rendered)` produces (or raises) as the actual webhook body; a safer-but-
 * different construction here would silently diverge this port's webhook payloads from Python's
 * for any alarm name/explanation containing those characters.
 */
export function renderWebhookAlarmFiringTemplate(vars: AlarmTemplateVars): string {
  return `{
  "event_type": "alarm_firing",
  "alarm_id": "${vars.alarmId ?? ""}",
  "alarm_name": "${vars.alarmName}",
  "explanation": "${vars.alarmExplanation}",
  "fired_at": "${vars.firedAt ?? ""}",
  "delivery_id": "${vars.deliveryId ?? ""}"
}`;
}

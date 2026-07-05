import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import {
  buildSlackAlarmFiringPayload,
  renderEmailAlarmFiring,
  renderEmailAlarmResolved,
  renderTelegramAlarmFiring,
  renderWebhookAlarmFiringTemplate,
} from "../../src/notifiers/templates.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Phase H rename: this directory was backend-node/ before cutover, and the sibling Python
// implementation these Jinja source templates live in moved from backend/ to
// backend-python-legacy/ in the same rename -- both halves of this relative path changed.
const TEMPLATES_ROOT = path.resolve(
  __dirname,
  "../../../backend-python-legacy/src/manifold/notifiers/templates",
);

function pythonTemplate(relPath: string): string {
  return readFileSync(path.join(TEMPLATES_ROOT, relPath), "utf8");
}

test("renderEmailAlarmFiring: byte-for-byte match against the Jinja source with vars substituted", () => {
  const expected = pythonTemplate("email/alarm_firing.txt")
    .replace("{{ alarm_name }}", "Netflix")
    .replace("{{ alarm_explanation }}", "Balance below threshold")
    .replace("{{ fired_at }}", "2026-01-01T00:00:00Z");
  const actual = renderEmailAlarmFiring({
    alarmId: "a1",
    alarmName: "Netflix",
    alarmExplanation: "Balance below threshold",
    firedAt: "2026-01-01T00:00:00Z",
  });
  assert.equal(actual, expected);
});

test("renderEmailAlarmResolved: byte-for-byte match", () => {
  const expected = pythonTemplate("email/alarm_resolved.txt")
    .replace("{{ alarm_name }}", "Netflix")
    .replace("{{ resolved_at }}", "2026-01-02T00:00:00Z");
  const actual = renderEmailAlarmResolved({
    alarmId: "a1",
    alarmName: "Netflix",
    alarmExplanation: "",
    resolvedAt: "2026-01-02T00:00:00Z",
  });
  assert.equal(actual, expected);
});

test("renderTelegramAlarmFiring: byte-for-byte match", () => {
  const expected = pythonTemplate("telegram/alarm_firing.md")
    .replace("{{ alarm_name }}", "Netflix")
    .replace("{{ alarm_explanation }}", "Balance below threshold")
    .replace("{{ fired_at }}", "2026-01-01T00:00:00Z");
  const actual = renderTelegramAlarmFiring({
    alarmId: "a1",
    alarmName: "Netflix",
    alarmExplanation: "Balance below threshold",
    firedAt: "2026-01-01T00:00:00Z",
  });
  assert.equal(actual, expected);
});

test("buildSlackAlarmFiringPayload: matches the parsed shape of the Jinja slack template", () => {
  const payload = buildSlackAlarmFiringPayload({
    alarmId: "a1",
    alarmName: "Netflix",
    alarmExplanation: "Balance below threshold",
    firedAt: "2026-01-01T00:00:00Z",
  });
  assert.deepEqual(payload, {
    blocks: [
      { type: "header", text: { type: "plain_text", text: "🚨 Alarm: Netflix" } },
      { type: "section", text: { type: "mrkdwn", text: "Balance below threshold" } },
      { type: "context", elements: [{ type: "mrkdwn", text: "Fired at 2026-01-01T00:00:00Z" }] },
    ],
  });
});

test("renderWebhookAlarmFiringTemplate: matches the Jinja template's literal substitution + parses as JSON", () => {
  const rendered = renderWebhookAlarmFiringTemplate({
    alarmId: "a1",
    alarmName: "Netflix",
    alarmExplanation: "Balance below threshold",
    firedAt: "2026-01-01T00:00:00Z",
    deliveryId: "d1",
  });
  const parsed = JSON.parse(rendered);
  assert.deepEqual(parsed, {
    event_type: "alarm_firing",
    alarm_id: "a1",
    alarm_name: "Netflix",
    explanation: "Balance below threshold",
    fired_at: "2026-01-01T00:00:00Z",
    delivery_id: "d1",
  });
});

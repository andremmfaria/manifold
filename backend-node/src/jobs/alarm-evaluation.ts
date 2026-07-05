import type { EntityManager } from "@mikro-orm/core";

import { withUserDek } from "../auth/dek.js";
import { evaluateAlarm } from "../domain/alarm-engine/evaluator-service.js";
import { AlarmDefinition } from "../entities/alarms.js";
import type { JobsClient } from "./client.js";

/**
 * Node port of `manifold.domain.alarm_evaluator.AlarmEvaluatorService.evaluate_all_active` /
 * `_evaluate_user_alarms`'s top-level loop -- the piece `domain/alarm-engine/evaluator-service.ts`'s
 * own doc comment explicitly left to Phase F2.4 ("this top-level cron/DEK-context wiring is owned
 * by Phase F0's `withUserDek` helper + Phase F2.4's BullMQ worker"). Groups active alarms by owner
 * (a raw, unencrypted `user_id` column read -- no DEK needed for that part), then opens each
 * owner's DEK context exactly once via F0's `withUserDek` and evaluates that owner's active alarms
 * in `created_at` order, matching Python's `_load_alarms` ordering exactly.
 */
export async function evaluateAllActiveAlarms(
  em: EntityManager,
  secretKey: string,
  jobsClient: JobsClient,
  now: Date = new Date(),
): Promise<void> {
  const rows = (await em
    .getConnection()
    .execute("select id, user_id from alarm_definitions where status = ?", ["active"])) as Array<{
    id: string;
    user_id: string;
  }>;

  const alarmIdsByUser = new Map<string, string[]>();
  for (const row of rows) {
    const userId = String(row.user_id);
    const bucket = alarmIdsByUser.get(userId);
    if (bucket === undefined) {
      alarmIdsByUser.set(userId, [String(row.id)]);
    } else {
      bucket.push(String(row.id));
    }
  }

  for (const [userId, alarmIds] of alarmIdsByUser) {
    await withUserDek(em, userId, secretKey, async (ownerEm) => {
      const alarms = await ownerEm.find(
        AlarmDefinition,
        { user: userId, id: { $in: alarmIds }, status: "active" } as never,
        { orderBy: { createdAt: "asc" } },
      );
      for (const alarm of alarms) {
        await evaluateAlarm({ em: ownerEm, alarm, now, jobsClient });
      }
    });
  }
}

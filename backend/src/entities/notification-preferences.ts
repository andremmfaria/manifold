import type { Opt } from "@mikro-orm/core";
import { Entity, OneToOne, Property } from "@mikro-orm/decorators/es";

import { User } from "./users.js";

/**
 * `notification_preferences` -- Phase I.3 (plan §9 item 3). NET NEW table, no Python/alembic
 * counterpart (verified: no equivalent anywhere in `backend-python-legacy/src/manifold/`). Same
 * 1:1-via-shared-PK shape as `preferences.ts`'s `UserPreferences` (Phase I.2) -- one row per user,
 * keyed by `user_id` directly.
 *
 * These are PERSONAL notification preferences (which events reach a given user, and whether at
 * all) -- distinct from the existing `NotifierConfig` entity (`entities/alarms.ts`), which
 * configures shared delivery CHANNELS (email/Slack/webhook/Telegram transport config), not
 * per-user opt-in/opt-out. Nothing in the dispatcher (`domain/notifiers/dispatcher.ts`) reads
 * these yet -- see this item's handler doc comment for the same "storage + endpoint only" scope
 * note as I.2's preferences.
 */
@Entity({ tableName: "notification_preferences" })
export class NotificationPreferences {
  @OneToOne(() => User, { primary: true, fieldName: "user_id" })
  user!: User;

  @Property({ type: "boolean", default: true })
  alarmFires: boolean = true;

  @Property({ type: "boolean", default: true })
  largeTransaction: boolean = true;

  @Property({ type: "boolean", default: true })
  syncFailures: boolean = true;

  @Property({ type: "boolean", default: false })
  weeklySummary: boolean = false;

  /** Defaults to `true` unlike the others (opt-out, not opt-in) -- security notices are the one
   *  category a user should have to deliberately turn off, not deliberately turn on. */
  @Property({ type: "boolean", default: true })
  securityAlerts: boolean = true;

  @Property({ type: "datetime", onCreate: () => new Date() })
  createdAt!: Opt<Date>;

  @Property({ type: "datetime", onCreate: () => new Date(), onUpdate: () => new Date() })
  updatedAt!: Opt<Date>;
}

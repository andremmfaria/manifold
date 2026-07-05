import type { Opt } from "@mikro-orm/core";
import { Entity, OneToOne, Property } from "@mikro-orm/decorators/es";

import { User } from "./users.js";

/**
 * `user_preferences` -- Phase I.2 (plan §9 item 2). NET NEW table, no Python/alembic
 * counterpart (verified: no equivalent anywhere in `backend-python-legacy/src/manifold/`). One
 * row per user, keyed directly by `user_id` (not a separate uuid PK) since the relationship is
 * strictly 1:1 and there is never a reason to look this up except by owning user.
 *
 * Scope note: this stores display preferences; it deliberately does NOT wire `date_format`/
 * `number_format` into every render call site across the frontend (that would be a much larger,
 * separate undertaking touching dozens of components) or make `default_page` actually redirect
 * app navigation -- the plan item's own acceptance is "new storage table + GET/PATCH" only, not
 * "apply everywhere". Flagged explicitly, not silently narrowed.
 */
@Entity({ tableName: "user_preferences" })
export class UserPreferences {
  @OneToOne(() => User, { primary: true, fieldName: "user_id" })
  user!: User;

  /** ISO 4217 currency code. */
  @Property({ type: "string", length: 3, default: "GBP" })
  currency: string = "GBP";

  /** One of the main nav routes (e.g. "overview", "accounts", "transactions"); validated against
   *  a fixed allowlist at the contract/handler layer, not a DB-level enum/FK. */
  @Property({ type: "string", length: 32, default: "overview" })
  defaultPage: string = "overview";

  /** One of the contract's `DateFormat` enum values: "iso" (YYYY-MM-DD), "uk" (DD/MM/YYYY),
   *  "us" (MM/DD/YYYY). */
  @Property({ type: "string", length: 8, default: "iso" })
  dateFormat: string = "iso";

  /** One of the contract's `NumberFormat` enum values, naming the grouping/decimal convention:
   *  "comma_group_period_decimal" (1,234.56), "period_group_comma_decimal" (1.234,56),
   *  "space_group_period_decimal" (1 234.56). */
  @Property({ type: "string", length: 32, default: "comma_group_period_decimal" })
  numberFormat: string = "comma_group_period_decimal";

  @Property({ type: "datetime", onCreate: () => new Date() })
  createdAt!: Opt<Date>;

  @Property({ type: "datetime", onCreate: () => new Date(), onUpdate: () => new Date() })
  updatedAt!: Opt<Date>;
}

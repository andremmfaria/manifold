import "@typespec/http";

using TypeSpec.Http;

namespace Manifold;

/** Phase I.2 (plan §9 item 2): net-new resource, no Python/alembic counterpart. Scope note (see
 * `backend/src/entities/preferences.ts`'s doc comment): storage + endpoint only -- `date_format`/
 * `number_format` are not wired into every render call site, and `default_page` does not itself
 * redirect app navigation. */
model UserPreferences {
  currency: string;
  default_page: DefaultPage;
  date_format: DateFormat;
  number_format: NumberFormat;
  updated_at?: utcDateTime;
}

model UserPreferencesUpdateRequest {
  @minLength(3)
  @maxLength(3)
  currency?: string;
  default_page?: DefaultPage;
  date_format?: DateFormat;
  number_format?: NumberFormat;
}

/** Fixed allowlist of the main nav landing routes -- matches frontend/src/components/layout/
 * Sidebar.tsx's memberItems plus the dashboard root. */
enum DefaultPage {
  overview,
  transactions,
  accounts,
  cards,
  connections,
  alarms,
  notifiers,
  direct_debits,
  standing_orders,
}

/** iso = YYYY-MM-DD, uk = DD/MM/YYYY, us = MM/DD/YYYY. */
enum DateFormat {
  iso,
  uk,
  us,
}

/** Named for the grouping/decimal convention they represent, not a literal example. */
enum NumberFormat {
  comma_group_period_decimal,
  period_group_comma_decimal,
  space_group_period_decimal,
}

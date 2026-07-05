/**
 * Phase I.2 (plan §9 item 2) -- HTTP handler layer for the net-new `user-preferences` resource
 * (2 operations: `getUserPreferences`/`updateUserPreferences`). No Python source to port from
 * (verified: no equivalent anywhere in `backend-python-legacy/src/manifold/`) -- follows the
 * existing `session-settings.ts` handler's own get-or-create-on-write pattern (GET returns
 * defaults without creating a row if none exists yet; PATCH creates-or-updates), just keyed by
 * the authenticated user's own id instead of a single fixed `"default"` row.
 */
import type { RequestHandler } from "express";

import { User } from "../entities/users.js";
import { UserPreferences } from "../entities/preferences.js";
import type { HandlerDeps, HandlerRoute } from "./route-types.js";
import { route } from "./route-types.js";

const DEFAULTS = {
  currency: "GBP",
  default_page: "overview",
  date_format: "iso",
  number_format: "comma_group_period_decimal",
} as const;

function serialize(row: UserPreferences | null) {
  if (row === null) {
    return { ...DEFAULTS, updated_at: undefined };
  }
  return {
    currency: row.currency,
    default_page: row.defaultPage,
    date_format: row.dateFormat,
    number_format: row.numberFormat,
    updated_at: row.updatedAt.toISOString(),
  };
}

export function createUserPreferencesHandlers(_deps: HandlerDeps): { routes: HandlerRoute[] } {
  const getUserPreferences: RequestHandler = (req, res, next) => {
    void (async () => {
      const em = req.authEm!;
      const userId = req.authUser!.id;
      const row = await em.findOne(UserPreferences, { user: userId });
      res.status(200).json(serialize(row));
    })().catch(next);
  };

  const updateUserPreferences: RequestHandler = (req, res, next) => {
    void (async () => {
      const em = req.authEm!;
      const userId = req.authUser!.id;
      const body = req.body as {
        currency?: string;
        default_page?: string;
        date_format?: string;
        number_format?: string;
      };
      let row = await em.findOne(UserPreferences, { user: userId });
      if (row === null) {
        row = em.create(UserPreferences, {
          user: em.getReference(User, userId),
          currency: body.currency ?? DEFAULTS.currency,
          defaultPage: body.default_page ?? DEFAULTS.default_page,
          dateFormat: body.date_format ?? DEFAULTS.date_format,
          numberFormat: body.number_format ?? DEFAULTS.number_format,
        });
      } else {
        if (body.currency !== undefined) row.currency = body.currency;
        if (body.default_page !== undefined) row.defaultPage = body.default_page;
        if (body.date_format !== undefined) row.dateFormat = body.date_format;
        if (body.number_format !== undefined) row.numberFormat = body.number_format;
      }
      await em.flush();
      res.status(200).json(serialize(row));
    })().catch(next);
  };

  return {
    routes: [
      route("get", "/api/v1/users/me/preferences", getUserPreferences),
      route("patch", "/api/v1/users/me/preferences", updateUserPreferences),
    ],
  };
}

/**
 * Phase F1 "events" resource-group handler module -- port of `api/events.py` (2 operations).
 * `Event` has a direct `user` FK (no account-mediated ownership like `accounts`/`connections`),
 * so the scope-check is a single-hop lookup rather than the two-phase account-scope dance
 * `handlers/accounts.ts` needs.
 *
 * Both ops decrypt `payload`/`explanation` (`EncryptedJSONType`/`EncryptedTextType` on `Event`),
 * so both need the owning user's DEK context open before touching a hydrated `Event` entity --
 * `listEvents` fans out per-owner via `auth/scope.ts::queryPerOwner` (never a single cross-owner
 * query decrypted under one shared context, per F0's F6 acceptance criterion), then re-sorts the
 * merged rows back into the Python source's `recorded_at desc` global order (the same
 * re-assembly step `handlers/accounts.ts::listAccounts` documents for the same per-owner-batching
 * reason). `getEvent` phase-1's existence/ownership check reads only the unencrypted `id`/`user`
 * columns (via MikroORM's `fields` partial-load), matching `accounts.ts::loadAccountScopeRow`'s
 * established pattern for the same "never touch an encrypted column under the wrong DEK context"
 * reason.
 */
import type { RequestHandler } from "express";
import type { EntityManager } from "@mikro-orm/core";

import { Event } from "../entities/events.js";
import {
  assertInScope,
  getAccessibleScope,
  queryPerOwner,
  resolveOwnerUserId,
} from "../auth/scope.js";
import { withUserDek } from "../auth/dek.js";
import { OutOfScopeError } from "../auth/errors.js";
import { route, type HandlerDeps, type HandlerRoute } from "./route-types.js";

function serializeEvent(item: Event) {
  return {
    id: item.id,
    event_type: item.eventType,
    source_type: item.sourceType,
    confidence: item.confidence != null ? Number(item.confidence) : undefined,
    account_id: item.account?.id ?? undefined,
    user_id: item.user.id,
    payload: (item.payload as Record<string, never>) ?? undefined,
    occurred_at: item.occurredAt.toISOString(),
    recorded_at: item.recordedAt.toISOString(),
    explanation: item.explanation ?? undefined,
  };
}

interface EventScopeRow {
  id: string;
  user: { id: string } | string;
}

export function createEventsHandlers(deps: HandlerDeps): { routes: HandlerRoute[] } {
  const { secretKey } = deps;

  const listEvents: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      const em: EntityManager = req.authEm!;
      const scope = await getAccessibleScope(em, user.id, "events", "R");

      const merged = await queryPerOwner(em, scope, secretKey, (ownerEm, ownerId) =>
        ownerEm.find(Event, { user: ownerId } as never),
      );
      merged.sort((a, b) => b.recordedAt.getTime() - a.recordedAt.getTime());
      res.status(200).json(merged.map(serializeEvent));
    })().catch(next);
  };

  const getEvent: RequestHandler = (req, res, next) => {
    void (async () => {
      const user = req.authUser!;
      const em: EntityManager = req.authEm!;
      const eventId = String(req.params.event_id);

      const row = await em.findOne(Event, { id: eventId } as never, {
        fields: ["id", "user"] as never,
      });
      const ownerId = row === null ? null : resolveOwnerUserId(row as EventScopeRow);
      if (row === null || ownerId === null) {
        throw new OutOfScopeError();
      }
      const scope = await getAccessibleScope(em, user.id, "events", "R");
      assertInScope(scope, ownerId);

      const item = await withUserDek(em, ownerId, secretKey, (ownerEm) =>
        ownerEm.findOne(Event, { id: eventId } as never),
      );
      if (item === null) {
        throw new OutOfScopeError();
      }
      res.status(200).json(serializeEvent(item));
    })().catch(next);
  };

  return {
    routes: [
      route("get", "/api/v1/events", listEvents),
      route("get", "/api/v1/events/:event_id", getEvent),
    ],
  };
}

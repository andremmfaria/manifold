/**
 * Phase I.6 (plan §9 item 6): centralized write-side helper for the security/administrative
 * audit log (`entities/audit-log.ts`'s doc comment explains the scope boundary). Every call site
 * that instruments an event imports `recordAuditEvent` from here rather than constructing an
 * `AuditLogEntry` directly, so the shape stays uniform.
 *
 * Instrumented call sites (the deliberately-scoped list, not "everything"):
 *  - `handlers/auth.ts`: login success/failure, logout, password change, invite acceptance.
 *  - `handlers/users.ts`: user create/update/deactivate, access-grant create/revoke.
 *  - `handlers/admin.ts`: user invite.
 *
 * Deliberately NOT flushed here -- matches `domain/users.ts::revokeSessionTokens`'s own
 * documented "no commit, caller commits" convention. Every call site above already calls
 * `em.flush()` for its own primary write (or is added here specifically because a failure path
 * previously had no flush at all -- see the login-failure case in `handlers/auth.ts`, which now
 * flushes explicitly before throwing so the audit row survives the request's own AuthError).
 */
import type { EntityManager } from "@mikro-orm/core";

import { AuditLogEntry } from "../entities/audit-log.js";
import { User } from "../entities/users.js";

export interface RecordAuditEventInput {
  /** `null` for events with no resolvable actor (e.g. a login attempt against an unknown username). */
  actorUserId: string | null;
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  metadata?: Record<string, unknown> | null;
  ipAddress?: string | null;
}

export function recordAuditEvent(em: EntityManager, input: RecordAuditEventInput): AuditLogEntry {
  return em.create(AuditLogEntry, {
    actorUser: input.actorUserId !== null ? em.getReference(User, input.actorUserId) : null,
    action: input.action,
    targetType: input.targetType ?? null,
    targetId: input.targetId ?? null,
    metadata: input.metadata ?? null,
    ipAddress: input.ipAddress ?? null,
    occurredAt: new Date(),
  });
}

export interface AuditLogFilter {
  actorUserId?: string;
  action?: string;
  targetType?: string;
  from?: Date;
  to?: Date;
  /** Capped/defaulted by the handler layer -- this module has no opinion on HTTP-facing defaults. */
  limit: number;
}

/** Read side, kept alongside the write helper since both operate on the same entity shape --
 *  no separate `handlers/audit-log.ts`-local query-building needed. */
export async function listAuditLog(
  em: EntityManager,
  filter: AuditLogFilter,
): Promise<AuditLogEntry[]> {
  const where: Record<string, unknown> = {};
  if (filter.actorUserId !== undefined) {
    where.actorUser = filter.actorUserId;
  }
  if (filter.action !== undefined) {
    where.action = filter.action;
  }
  if (filter.targetType !== undefined) {
    where.targetType = filter.targetType;
  }
  if (filter.from !== undefined || filter.to !== undefined) {
    where.occurredAt = {
      ...(filter.from !== undefined ? { $gte: filter.from } : {}),
      ...(filter.to !== undefined ? { $lte: filter.to } : {}),
    };
  }
  return em.find(AuditLogEntry, where, {
    orderBy: { occurredAt: "desc" },
    limit: filter.limit,
    populate: ["actorUser"],
  });
}

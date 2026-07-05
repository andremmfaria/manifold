import "@typespec/http";

using TypeSpec.Http;

namespace Manifold;

/**
 * Phase I.6 (plan §9 item 6): net-new resource, no Python equivalent. See
 * backend/src/entities/audit-log.ts's doc comment for the scope boundary (security/administrative
 * events only, not a generic data-mutation log).
 */
model AuditLogEntry {
  id: string;
  actor_user_id?: string;
  /** Denormalized at read time for display convenience; absent if the actor user no longer
   * exists (the FK is `on delete set null`, so old entries survive user deletion). */
  actor_username?: string;
  action: string;
  target_type?: string;
  target_id?: string;
  metadata?: Record<unknown>;
  ip_address?: string;
  occurred_at: utcDateTime;
}

/**
 * Node port of `manifold.domain.ownership` (`get_accessible_scope`, `resolve_owner_user_id`), plus
 * the per-owner-DEK query-merge utility plan §8 Phase F0 task 3 assigns to this module (used by
 * the accounts/transactions/cards/dashboard/direct-debits/standing-orders list handlers Phase F1
 * will build). The 404-not-403 rule lives here too (`assertInScope`/`OutOfScopeError`): a resource
 * outside the caller's scope must read as "doesn't exist", never "exists but forbidden", so an
 * unauthorized caller can't distinguish "not mine" from "not real".
 *
 * Phase I.5 (plan §9 item 5): `getAccessibleScope` is now per-(resource_group, level) rather than
 * one flat whole-account scope -- `resourceGroup` and `requiredLevel` are REQUIRED parameters
 * (not optional/defaulted) so every call site must be updated deliberately, not silently left on
 * an old default; TypeScript enforces this across every handler at compile time.
 */
import type { EntityManager } from "@mikro-orm/core";

import type { AccessLevel, ResourceGroup } from "../entities/users.js";
import { AccountAccess } from "../entities/users.js";
import { withUserDek } from "./dek.js";
import { OutOfScopeError } from "./errors.js";

/**
 * Port of `get_accessible_scope`, extended for Phase I.5's per-resource-group R/RW model: the
 * caller's own id (always full RW on their own data, regardless of any grant) plus every owner
 * who has granted the caller `resourceGroup` access at >= `requiredLevel` via `AccountAccess`.
 * `R` is satisfied by either an `R` or `RW` grant; `RW` requires an `RW` grant specifically.
 * Returns a `Set` of owner-user-id strings.
 */
export async function getAccessibleScope(
  em: EntityManager,
  currentUserId: string,
  resourceGroup: ResourceGroup,
  requiredLevel: AccessLevel,
): Promise<Set<string>> {
  const scope = new Set<string>([currentUserId]);
  const levels: AccessLevel[] = requiredLevel === "R" ? ["R", "RW"] : ["RW"];
  const grants = await em.find(AccountAccess, {
    granteeUser: currentUserId,
    resourceGroup,
    level: { $in: levels },
  });
  for (const grant of grants) {
    scope.add(String(grant.ownerUser.id));
  }
  return scope;
}

/**
 * Port of `resolve_owner_user_id`. Python checks the literal attribute names `user_id`/
 * `owner_user_id` because SQLAlchemy models expose the raw FK column directly. This port's
 * entities model the same relationship as a `ManyToOne` reference (`Account.user`,
 * `AccountAccess.ownerUser`, ...), never a bare id string property -- so the equivalent check here
 * is against the reference properties `user`/`ownerUser`, unwrapping `.id` from whichever is
 * present. Deliberate naming divergence from the Python attribute names, not a parity gap: the
 * *behavior* (find this resource's owning user id, or `null` if neither property is set) is
 * identical.
 */
export function resolveOwnerUserId(resource: unknown): string | null {
  if (resource === null || typeof resource !== "object") {
    return null;
  }
  const record = resource as Record<string, unknown>;
  for (const key of ["user", "ownerUser"]) {
    const value = record[key];
    if (value === null || value === undefined) {
      continue;
    }
    if (typeof value === "string") {
      return value;
    }
    if (typeof value === "object" && "id" in (value as Record<string, unknown>)) {
      return String((value as { id: unknown }).id);
    }
  }
  return null;
}

/** Throws `OutOfScopeError` (404, never 403) if `ownerUserId` is not in the caller's scope. */
export function assertInScope(scope: Set<string>, ownerUserId: string): void {
  if (!scope.has(ownerUserId)) {
    throw new OutOfScopeError();
  }
}

/**
 * Per-owner-DEK query-merge utility (plan §8 Phase F0 task 3 / F6 acceptance): runs `fn` once per
 * distinct owner in `ownerIds`, each invocation under that owner's own DEK context via a dedicated
 * `em.fork()` (`withUserDek`), and concatenates the per-owner result arrays -- never a single
 * cross-owner query decrypted under one shared context. Intended for the accounts/transactions/
 * cards/dashboard/direct-debits/standing-orders list handlers (Phase F1), which must merge rows
 * spanning the caller's own account plus every peer-granted owner's accounts.
 */
export async function queryPerOwner<T>(
  em: EntityManager,
  ownerIds: Iterable<string>,
  secretKey: string,
  fn: (ownerEm: EntityManager, ownerId: string) => T[] | Promise<T[]>,
): Promise<T[]> {
  const results: T[] = [];
  for (const ownerId of ownerIds) {
    const rows = await withUserDek(em, ownerId, secretKey, (ownerEm) => fn(ownerEm, ownerId));
    results.push(...rows);
  }
  return results;
}

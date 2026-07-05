/**
 * Phase F1 -- HTTP handler layer for the `users` resource group (9 operations), a port of
 * `api/users.py`. Thin plumbing only: superadmin gating, request/response shaping, 404 mapping --
 * all password/DEK/last-superadmin business rules already live in `domain/users.ts` and are
 * consumed here, never re-implemented (per the plan's "no inline business logic in handlers" rule).
 *
 * GROUND-TRUTH DELTA (flagged, not silently applied): the task brief for this module said to
 * gate ALL 9 operations behind `requireSuperadmin`. The Python source (`api/users.py`) does NOT --
 * only `listUsers`/`createUser`/`getUser`/`updateUser`/`deleteUser` depend on `require_superadmin`.
 * `lookupUserByUsername`, `listAccessGrants`, `createAccessGrant`, `deleteAccessGrant` depend on
 * plain `get_current_user` (any authenticated user) -- this is a deliberate self-service feature
 * (a regular user resolves a peer's username to an id, then grants THAT peer read access to their
 * OWN accounts). Gating those 4 behind superadmin would break the feature entirely (only
 * superadmins could ever grant/list/revoke access), so this port follows the Python ground truth
 * (business logic) over the brief's generalized one-line gating instruction, per this phase's own
 * "Python source = business-logic ground truth" priority. Flagged in the handoff report.
 *
 * CONTRACT DELTA: the contract addresses access-grant list/create by `/users/{user_id}/access-
 * grants` (an explicit path param), whereas Python's `api/users.py` only ever exposes the CALLER's
 * OWN grants via a fixed `/me/access` path (no param). This port keeps Python's actual scoping rule
 * (a caller may only list/create grants where `user_id` is decrypted as their own id) but reachable
 * through the contract's parameterized path -- `user_id !== req.authUser.id` returns 404 (`assert
 * InScope`'s own out-of-scope shape), not a silent 200 for someone else's grants.
 */
import type { RequestHandler } from "express";

import { requireSuperadmin } from "../middleware/auth.js";
import { OutOfScopeError } from "../auth/errors.js";
import { createUser, deactivateUser, updateUser as domainUpdateUser } from "../domain/users.js";
import { recordAuditEvent } from "../domain/audit-log.js";
import { AccountAccess, RESOURCE_GROUPS, User } from "../entities/users.js";
import type { AccessLevel, ResourceGroup } from "../entities/users.js";
import type { HandlerDeps, HandlerRoute } from "./route-types.js";
import { route } from "./route-types.js";

/** Local error shape for the 2 users.py 422/404s that don't fit `OutOfScopeError`'s fixed
 *  `"not_found"` code (`self_grant_forbidden`, `grantee_not_found`) -- same
 *  `{status, code}` contract `middleware/error-handler.ts` already knows how to map generically. */
class UsersHandlerError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string) {
    super(code);
    this.name = "UsersHandlerError";
    this.status = status;
    this.code = code;
  }
}

function serializeUser(user: User) {
  return {
    id: user.id,
    username: user.username,
    email: user.email ?? undefined,
    first_name: user.firstName ?? undefined,
    last_name: user.lastName ?? undefined,
    is_superadmin: user.isSuperadmin,
    is_active: user.isActive,
    must_change_password: user.mustChangePassword,
    created_at: user.createdAt.toISOString(),
  };
}

function serializeAccessGrant(grant: AccountAccess, granteeUsername: string) {
  return {
    id: grant.id,
    owner_user_id: grant.ownerUser.id,
    grantee_user_id: grant.granteeUser.id,
    grantee_username: granteeUsername,
    resource_group: grant.resourceGroup,
    level: grant.level,
    granted_at: grant.grantedAt.toISOString(),
    granted_by: grant.grantedBy?.id ?? undefined,
  };
}

export function createUsersHandlers(deps: HandlerDeps): { routes: HandlerRoute[] } {
  const { secretKey } = deps;

  const listUsers: RequestHandler = (req, res, next) => {
    void (async () => {
      const em = req.authEm!;
      const users = await em.find(User, {});
      res.status(200).json(users.map(serializeUser));
    })().catch(next);
  };

  const createUserHandler: RequestHandler = (req, res, next) => {
    void (async () => {
      const em = req.authEm!;
      const authUser = req.authUser!;
      const body = req.body as {
        username: string;
        password: string;
        is_superadmin?: boolean;
        email?: string;
        first_name?: string;
        last_name?: string;
        must_change_password?: boolean;
      };
      const user = await createUser(
        em,
        {
          username: body.username,
          password: body.password,
          isSuperadmin: body.is_superadmin ?? false,
          email: body.email ?? null,
          firstName: body.first_name ?? null,
          lastName: body.last_name ?? null,
          mustChangePassword: body.must_change_password ?? false,
        },
        secretKey,
      );
      recordAuditEvent(em, {
        actorUserId: authUser.id,
        action: "user_created",
        targetType: "user",
        targetId: user.id,
        metadata: { username: user.username },
      });
      await em.flush();
      res.status(201).json(serializeUser(user));
    })().catch(next);
  };

  /** Registered before `/:user_id` -- Express dispatches by registration order, and `:user_id`
   *  (a single path segment, same shape as `/lookup`) would otherwise swallow this route. */
  const lookupUserByUsername: RequestHandler = (req, res, next) => {
    void (async () => {
      const em = req.authEm!;
      const username = String(req.query.username ?? "");
      const user = await em.findOne(User, { username });
      if (user === null || !user.isActive) {
        throw new OutOfScopeError();
      }
      res.status(200).json({
        id: user.id,
        username: user.username,
        first_name: user.firstName ?? undefined,
        last_name: user.lastName ?? undefined,
      });
    })().catch(next);
  };

  const getUser: RequestHandler = (req, res, next) => {
    void (async () => {
      const em = req.authEm!;
      const user = await em.findOne(User, { id: String(req.params.user_id) });
      if (user === null) {
        throw new OutOfScopeError();
      }
      res.status(200).json(serializeUser(user));
    })().catch(next);
  };

  const updateUser: RequestHandler = (req, res, next) => {
    void (async () => {
      const em = req.authEm!;
      const authUser = req.authUser!;
      const user = await em.findOne(User, { id: String(req.params.user_id) });
      if (user === null) {
        throw new OutOfScopeError();
      }
      const body = req.body as {
        is_active?: boolean;
        is_superadmin?: boolean;
        first_name?: string;
        last_name?: string;
        must_change_password?: boolean;
      };
      const updated = await domainUpdateUser(em, user, {
        isActive: body.is_active ?? undefined,
        isSuperadmin: body.is_superadmin ?? undefined,
        firstName: body.first_name ?? undefined,
        lastName: body.last_name ?? undefined,
        mustChangePassword: body.must_change_password ?? undefined,
      });
      recordAuditEvent(em, {
        actorUserId: authUser.id,
        action: "user_updated",
        targetType: "user",
        targetId: updated.id,
        metadata: { fields_changed: Object.keys(body) },
      });
      await em.flush();
      res.status(200).json(serializeUser(updated));
    })().catch(next);
  };

  /** Port of `api/users.py::delete_user` -- soft-delete via `deactivate_user`, never a real row
   *  delete (matches Python exactly: last-active-superadmin guard applies here too). */
  const deleteUser: RequestHandler = (req, res, next) => {
    void (async () => {
      const em = req.authEm!;
      const authUser = req.authUser!;
      const user = await em.findOne(User, { id: String(req.params.user_id) });
      if (user === null) {
        throw new OutOfScopeError();
      }
      await deactivateUser(em, user);
      recordAuditEvent(em, {
        actorUserId: authUser.id,
        action: "user_deactivated",
        targetType: "user",
        targetId: user.id,
      });
      await em.flush();
      res.status(204).end();
    })().catch(next);
  };

  /** Registered before `/:user_id/access-grants` is irrelevant here (different segment count from
   *  `/access-grants/:grant_id`), but kept early in the route list for readability alongside
   *  `lookupUserByUsername`. */
  const deleteAccessGrant: RequestHandler = (req, res, next) => {
    void (async () => {
      const em = req.authEm!;
      const authUser = req.authUser!;
      const grant = await em.findOne(AccountAccess, { id: String(req.params.grant_id) });
      if (grant === null || grant.ownerUser.id !== authUser.id) {
        throw new OutOfScopeError();
      }
      const granteeUserId = grant.granteeUser.id;
      const resourceGroup = grant.resourceGroup;
      em.remove(grant);
      recordAuditEvent(em, {
        actorUserId: authUser.id,
        action: "access_grant_revoked",
        targetType: "user",
        targetId: granteeUserId,
        metadata: { resource_group: resourceGroup },
      });
      await em.flush();
      res.status(204).end();
    })().catch(next);
  };

  const listAccessGrants: RequestHandler = (req, res, next) => {
    void (async () => {
      const em = req.authEm!;
      const authUser = req.authUser!;
      const userId = String(req.params.user_id);
      if (userId !== authUser.id) {
        throw new OutOfScopeError();
      }
      const grants = await em.find(
        AccountAccess,
        { ownerUser: userId },
        { populate: ["granteeUser"] },
      );
      res.status(200).json(grants.map((g) => serializeAccessGrant(g, g.granteeUser.username)));
    })().catch(next);
  };

  /**
   * Phase I.5 (plan §9 item 5): body is now `{grantee_user_id, resource_group, level}` instead of
   * a whole-account `role`. UPSERT semantics -- if a grant for this exact
   * (owner, grantee, resource_group) triple already exists (the modal's "Save access" flow calls
   * this once per changed row, including changing an existing row's level from R to RW), its
   * `level` is updated in place rather than erroring on the unique constraint or creating a
   * duplicate row.
   */
  const createAccessGrant: RequestHandler = (req, res, next) => {
    void (async () => {
      const em = req.authEm!;
      const authUser = req.authUser!;
      const userId = String(req.params.user_id);
      if (userId !== authUser.id) {
        throw new OutOfScopeError();
      }
      const body = req.body as {
        grantee_user_id: string;
        resource_group: ResourceGroup;
        level: AccessLevel;
      };
      if (body.grantee_user_id === authUser.id) {
        throw new UsersHandlerError(422, "self_grant_forbidden");
      }
      if (!RESOURCE_GROUPS.includes(body.resource_group)) {
        throw new UsersHandlerError(422, "invalid_resource_group");
      }
      const grantee = await em.findOne(User, { id: body.grantee_user_id });
      if (grantee === null || !grantee.isActive) {
        throw new UsersHandlerError(404, "grantee_not_found");
      }
      const existing = await em.findOne(AccountAccess, {
        ownerUser: userId,
        granteeUser: grantee.id,
        resourceGroup: body.resource_group,
      });
      if (existing !== null) {
        existing.level = body.level;
        existing.grantedAt = new Date();
        existing.grantedBy = em.getReference(User, authUser.id);
        recordAuditEvent(em, {
          actorUserId: authUser.id,
          action: "access_grant_created",
          targetType: "user",
          targetId: grantee.id,
          metadata: { resource_group: body.resource_group, level: body.level },
        });
        await em.flush();
        res.status(201).json(serializeAccessGrant(existing, grantee.username));
        return;
      }
      const grant = em.create(AccountAccess, {
        ownerUser: em.getReference(User, userId),
        granteeUser: em.getReference(User, grantee.id),
        resourceGroup: body.resource_group,
        level: body.level,
        grantedAt: new Date(),
        grantedBy: em.getReference(User, authUser.id),
      });
      recordAuditEvent(em, {
        actorUserId: authUser.id,
        action: "access_grant_created",
        targetType: "user",
        targetId: grantee.id,
        metadata: { resource_group: body.resource_group, level: body.level },
      });
      await em.flush();
      res.status(201).json(serializeAccessGrant(grant, grantee.username));
    })().catch(next);
  };

  return {
    routes: [
      route("get", "/api/v1/users", requireSuperadmin, listUsers),
      route("post", "/api/v1/users", requireSuperadmin, createUserHandler),
      route("get", "/api/v1/users/lookup", lookupUserByUsername),
      route("delete", "/api/v1/users/access-grants/:grant_id", deleteAccessGrant),
      route("get", "/api/v1/users/:user_id", requireSuperadmin, getUser),
      route("patch", "/api/v1/users/:user_id", requireSuperadmin, updateUser),
      route("delete", "/api/v1/users/:user_id", requireSuperadmin, deleteUser),
      route("get", "/api/v1/users/:user_id/access-grants", listAccessGrants),
      route("post", "/api/v1/users/:user_id/access-grants", createAccessGrant),
    ],
  };
}

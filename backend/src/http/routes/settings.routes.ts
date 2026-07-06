import type { FastifyInstance } from "fastify";
import type { components } from "@manifold/api";
import {
  getInstanceSettings,
  updateInstanceSettingsFields,
  updateProviderCredentials,
} from "../../repositories/instance-settings.repo.js";
import {
  getUserById,
  countActiveAdmins,
  listAllUsers,
  toPublicUser,
  updateUser,
} from "../../repositories/users.repo.js";
import { createInvite } from "../../auth/invites.js";
import { requireAdmin } from "../middleware.js";
import { resolveInstanceDek } from "../actor-dek.js";

type UpdateInstanceSettingsRequest = components["schemas"]["UpdateInstanceSettingsRequest"];
type CreateUserInviteRequest = components["schemas"]["CreateUserInviteRequest"];
type UpdateUserRequest = components["schemas"]["UpdateUserRequest"];
type SecurityPolicy = components["schemas"]["SecurityPolicy"];
type UpdateProviderCredentialsRequest = components["schemas"]["UpdateProviderCredentialsRequest"];

/** v0 ships exactly these two provider ids (system-design.md §4's provider-scope note). */
const V0_PROVIDER_IDS = ["json_import", "truelayer"] as const;

export function registerSettingsRoutes(app: FastifyInstance): void {
  // Public — the unauthenticated login screen reads this to render
  // bootstrap-vs-login UI, and the idle-warning modal reads the real
  // configured timeout (system-design.md §5/§6 — not a secret, a UX value).
  app.get("/settings/instance", async (request) => {
    const settings = await getInstanceSettings(request.server.db, null);
    return {
      instance_name: settings?.instance_name ?? "Manifold",
      has_admin: settings?.bootstrapped_at != null,
      session_idle_timeout_minutes: settings?.session_idle_timeout_minutes ?? 30,
    };
  });

  app.patch<{ Body: UpdateInstanceSettingsRequest }>(
    "/settings/instance",
    { preHandler: requireAdmin },
    async (request) => {
      await updateInstanceSettingsFields(request.server.db, request.body);
      const settings = await getInstanceSettings(request.server.db, null);
      return {
        instance_name: settings?.instance_name ?? "Manifold",
        has_admin: settings?.bootstrapped_at != null,
        session_idle_timeout_minutes: settings?.session_idle_timeout_minutes ?? 30,
        password_policy: settings?.password_policy,
      };
    },
  );

  app.get("/settings/users", { preHandler: requireAdmin }, async (request) => {
    const users = await listAllUsers(request.server.db);
    return users.map(toPublicUser);
  });

  app.post<{ Body: CreateUserInviteRequest }>(
    "/settings/users",
    { preHandler: requireAdmin },
    async (request) => {
      const invite = await createInvite(request.server.db, request.actor!.id, request.body.email);
      return {
        id: invite.id,
        email: invite.email,
        invited_by: invite.invited_by,
        created_at: invite.created_at,
        expires_at: invite.expires_at,
        accepted_at: invite.accepted_at,
        accept_url: `/auth/invites/${invite.token}/accept`,
      };
    },
  );

  app.patch<{ Params: { id: string }; Body: UpdateUserRequest }>(
    "/settings/users/:id",
    { preHandler: requireAdmin },
    async (request, reply) => {
      const target = await getUserById(request.server.db, request.params.id);
      if (!target) {
        return reply.code(404).send({ error: "not_found", message: "User not found." });
      }

      // "Cannot remove last Admin" guard — covers both revoking is_admin and
      // deactivating the last remaining active Admin (system-design.md §7).
      const losingAdmin =
        target.is_admin &&
        target.is_active &&
        (request.body.is_admin === false || (request.body.is_active === false && target.is_admin));
      if (losingAdmin) {
        const activeAdmins = await countActiveAdmins(request.server.db);
        if (activeAdmins <= 1) {
          return reply.code(409).send({
            error: "last_admin",
            message: "Cannot remove Admin privileges from the last active Admin.",
          });
        }
      }

      await updateUser(request.server.db, request.params.id, request.body);
      const updated = await getUserById(request.server.db, request.params.id);
      return toPublicUser(updated!);
    },
  );

  app.delete<{ Params: { id: string } }>(
    "/settings/users/:id",
    { preHandler: requireAdmin },
    async (request, reply) => {
      const target = await getUserById(request.server.db, request.params.id);
      if (!target) {
        return reply.code(404).send({ error: "not_found", message: "User not found." });
      }
      if (target.is_admin && target.is_active) {
        const activeAdmins = await countActiveAdmins(request.server.db);
        if (activeAdmins <= 1) {
          return reply.code(409).send({
            error: "last_admin",
            message: "Cannot deactivate the last active Admin.",
          });
        }
      }
      await updateUser(request.server.db, request.params.id, { is_active: false });
      return reply.code(204).send();
    },
  );

  app.get("/settings/security-policy", { preHandler: requireAdmin }, async (request) => {
    const settings = await getInstanceSettings(request.server.db, null);
    return {
      session_idle_timeout_minutes: settings?.session_idle_timeout_minutes ?? 30,
      password_policy: settings?.password_policy,
    } as SecurityPolicy;
  });

  app.patch<{ Body: SecurityPolicy }>(
    "/settings/security-policy",
    { preHandler: requireAdmin },
    async (request) => {
      await updateInstanceSettingsFields(request.server.db, request.body);
      const settings = await getInstanceSettings(request.server.db, null);
      return {
        session_idle_timeout_minutes: settings?.session_idle_timeout_minutes ?? 30,
        password_policy: settings?.password_policy,
      } as SecurityPolicy;
    },
  );

  // Never exposes ciphertext/secret material — only { provider, configured }.
  app.get("/settings/providers", { preHandler: requireAdmin }, async (request) => {
    const dek = await resolveInstanceDek(request.server.db, request.server.keyProvider).catch(
      () => null,
    );
    const settings = await getInstanceSettings(request.server.db, dek);
    return V0_PROVIDER_IDS.map((provider) => ({
      provider,
      configured:
        provider === "json_import"
          ? true // no external credentials needed
          : Boolean(settings?.provider_credentials?.[provider]?.client_id),
    }));
  });

  app.patch<{ Body: UpdateProviderCredentialsRequest }>(
    "/settings/providers",
    { preHandler: requireAdmin },
    async (request, reply) => {
      if (request.body.provider === "json_import") {
        return reply.code(400).send({
          error: "not_applicable",
          message: "json_import has no credentials to configure.",
        });
      }
      const dek = await resolveInstanceDek(request.server.db, request.server.keyProvider);
      await updateProviderCredentials(request.server.db, dek, {
        provider: request.body.provider,
        client_id: request.body.client_id,
        client_secret: request.body.client_secret,
      });
      const settings = await getInstanceSettings(request.server.db, dek);
      return {
        provider: request.body.provider,
        configured: Boolean(settings?.provider_credentials?.[request.body.provider]?.client_id),
      };
    },
  );
}

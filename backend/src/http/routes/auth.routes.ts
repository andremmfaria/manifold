import type { FastifyInstance } from "fastify";
import type { components } from "@manifold/api";
import { bootstrapAdmin, BootstrapAlreadyCompletedError } from "../../auth/bootstrap.js";
import { login, InvalidCredentialsError } from "../../auth/login.js";
import { createInvite, acceptInvite, InviteInvalidError } from "../../auth/invites.js";
import { createSession, revokeSession, SESSION_COOKIE_NAME } from "../../auth/session.js";
import { toPublicUser } from "../../repositories/users.repo.js";
import { requireAdmin, requireAuth } from "../middleware.js";

type BootstrapRequest = components["schemas"]["BootstrapRequest"];
type LoginRequest = components["schemas"]["LoginRequest"];
type CreateInviteRequest = components["schemas"]["CreateInviteRequest"];
type AcceptInviteRequest = components["schemas"]["AcceptInviteRequest"];

const SESSION_COOKIE_OPTIONS = {
  httpOnly: true,
  sameSite: "lax" as const,
  path: "/",
  secure: process.env.NODE_ENV === "production",
};

export function registerAuthRoutes(app: FastifyInstance): void {
  app.post<{ Body: BootstrapRequest }>("/auth/bootstrap", async (request, reply) => {
    try {
      const admin = await bootstrapAdmin(
        request.server.db,
        request.server.keyProvider,
        request.body,
      );
      const session = await createSession(request.server.db, admin.id, {});
      reply.setCookie(SESSION_COOKIE_NAME, session.id, SESSION_COOKIE_OPTIONS);
      return { user: toPublicUser(admin), session };
    } catch (err) {
      if (err instanceof BootstrapAlreadyCompletedError) {
        return reply.code(409).send({ error: "already_bootstrapped", message: err.message });
      }
      throw err;
    }
  });

  app.post<{ Body: LoginRequest }>("/auth/login", async (request, reply) => {
    try {
      const { user, session } = await login(request.server.db, {
        email: request.body.email,
        password: request.body.password,
        rememberMe: request.body.remember_me,
        deviceLabel: request.headers["user-agent"] ?? null,
      });
      reply.setCookie(SESSION_COOKIE_NAME, session.id, SESSION_COOKIE_OPTIONS);
      return { user: toPublicUser(user), session };
    } catch (err) {
      if (err instanceof InvalidCredentialsError) {
        return reply.code(401).send({ error: "invalid_credentials", message: err.message });
      }
      throw err;
    }
  });

  app.post("/auth/logout", { preHandler: requireAuth }, async (request, reply) => {
    if (request.sessionId) {
      await revokeSession(request.server.db, request.sessionId);
    }
    reply.clearCookie(SESSION_COOKIE_NAME, { path: "/" });
    return reply.code(204).send();
  });

  app.post<{ Body: CreateInviteRequest }>(
    "/auth/invites",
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

  app.post<{ Params: { token: string }; Body: AcceptInviteRequest }>(
    "/auth/invites/:token/accept",
    async (request, reply) => {
      try {
        const { user, session } = await acceptInvite(
          request.server.db,
          request.server.keyProvider,
          request.params.token,
          request.body,
        );
        reply.setCookie(SESSION_COOKIE_NAME, session.id, SESSION_COOKIE_OPTIONS);
        return { user: toPublicUser(user), session };
      } catch (err) {
        if (err instanceof InviteInvalidError) {
          return reply.code(409).send({ error: "invalid_invite", message: err.message });
        }
        throw err;
      }
    },
  );
}

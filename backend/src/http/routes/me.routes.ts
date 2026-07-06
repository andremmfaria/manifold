import type { FastifyInstance } from "fastify";
import type { components } from "@manifold/api";
import { getUserById, toPublicUser, updateUser } from "../../repositories/users.repo.js";
import { getSessionById, type SessionRow } from "../../repositories/sessions.repo.js";
import { revokeSession } from "../../auth/session.js";
import { requireAuth } from "../middleware.js";

type UpdateMeRequest = components["schemas"]["UpdateMeRequest"];

export function registerMeRoutes(app: FastifyInstance): void {
  app.get("/me", { preHandler: requireAuth }, async (request, reply) => {
    const user = await getUserById(request.server.db, request.actor!.id);
    if (!user) return reply.code(404).send({ error: "not_found", message: "User not found." });
    return toPublicUser(user);
  });

  app.patch<{ Body: UpdateMeRequest }>(
    "/me",
    { preHandler: requireAuth },
    async (request, reply) => {
      if (request.body.name !== undefined) {
        await updateUser(request.server.db, request.actor!.id, { name: request.body.name });
      }
      const user = await getUserById(request.server.db, request.actor!.id);
      if (!user) return reply.code(404).send({ error: "not_found", message: "User not found." });
      return toPublicUser(user);
    },
  );

  app.delete<{ Params: { id: string } }>(
    "/me/sessions/:id",
    { preHandler: requireAuth },
    async (request, reply) => {
      const target: SessionRow | undefined = await getSessionById(
        request.server.db,
        request.params.id,
      );
      // Only the owning user may revoke their own session (v0: no admin
      // override, no session-list screen — the endpoint exists for
      // password-change invalidation and self-service revoke only).
      if (!target || target.user_id !== request.actor!.id) {
        return reply.code(404).send({ error: "not_found", message: "Session not found." });
      }
      await revokeSession(request.server.db, target.id);
      return reply.code(204).send();
    },
  );
}

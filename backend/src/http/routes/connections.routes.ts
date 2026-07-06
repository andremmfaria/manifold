import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { components } from "@manifold/api";
import { resolveScope } from "../../authz/grant-scope-resolver.js";
import { resolveUserDek } from "../actor-dek.js";
import {
  insertConnection,
  getConnectionById,
  getConnectionOwnerId,
  listConnectionsByUser,
  deleteConnection,
} from "../../repositories/connections.repo.js";
import { listSyncRunsByConnection } from "../../repositories/sync-runs.repo.js";
import { requireAuth } from "../middleware.js";
import type { FastifyReply, FastifyRequest } from "fastify";

type CreateConnectionBody =
  | components["schemas"]["CreateJsonImportConnectionRequest"]
  | components["schemas"]["CreateTrueLayerConnectionRequest"];

function toWireConnection(conn: Awaited<ReturnType<typeof getConnectionById>>) {
  if (!conn) return null;
  return {
    id: conn.id,
    user_id: conn.user_id,
    provider: conn.provider,
    display_name: conn.display_name,
    status: conn.status,
    consent_scopes: conn.consent_scopes,
    created_at: conn.created_at,
    last_sync_at: conn.last_sync_at,
  };
}

/**
 * Ownership check *before* decrypting anything (system-design.md §7/§8):
 * `credentials_ciphertext` is encrypted under the connection *owner's* DEK,
 * which is never the requesting actor's own DEK for someone else's
 * connection — attempting to decrypt with the wrong key throws (AES-GCM
 * auth-tag failure), so ownership must be resolved from a DEK-free column
 * first, or a cross-user request would 500 instead of 404.
 */
async function requireOwnedConnectionId(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
  action: "read" | "write",
): Promise<string | null> {
  const scope = resolveScope(request.actor!, "connections", action);
  const ownerId = await getConnectionOwnerId(request.server.db, request.params.id);
  if (!ownerId || !scope.ownerIds.includes(ownerId)) {
    await reply.code(404).send({ error: "not_found", message: "Connection not found." });
    return null;
  }
  return ownerId;
}

export function registerConnectionsRoutes(app: FastifyInstance): void {
  app.get("/connections", { preHandler: requireAuth }, async (request) => {
    const scope = resolveScope(request.actor!, "connections", "read");
    const dek = await resolveUserDek(
      request.server.db,
      request.server.keyProvider,
      request.actor!.id,
    );
    const all = await Promise.all(
      scope.ownerIds.map((ownerId) => listConnectionsByUser(request.server.db, dek, ownerId)),
    );
    return all.flat().map((c) => toWireConnection(c));
  });

  app.post<{ Body: CreateConnectionBody }>(
    "/connections",
    { preHandler: requireAuth },
    async (request, reply) => {
      const body = request.body;
      if (body.provider !== "json_import") {
        return reply.code(400).send({
          error: "not_supported",
          message:
            "Only the json_import provider can be added in v0 (truelayer OAuth ships Milestone 7).",
        });
      }

      const dek = await resolveUserDek(
        request.server.db,
        request.server.keyProvider,
        request.actor!.id,
      );
      const now = new Date().toISOString();
      const connectionId = randomUUID();

      await insertConnection(request.server.db, dek, {
        id: connectionId,
        user_id: request.actor!.id,
        provider: "json_import",
        display_name: body.display_name,
        status: "connected",
        credentials: JSON.stringify(body.source),
        consent_scopes: [],
        created_at: now,
        last_sync_at: null,
      });

      // Never processed synchronously — enqueued as a BullMQ job, returns
      // 201 immediately regardless of how long the worker takes (system-design.md §9).
      await request.server.syncQueue.add("sync", { connectionId });

      const created = await getConnectionById(request.server.db, dek, connectionId);
      return reply.code(201).send(toWireConnection(created));
    },
  );

  app.get<{ Params: { id: string } }>(
    "/connections/:id",
    { preHandler: requireAuth },
    async (request, reply) => {
      const ownerId = await requireOwnedConnectionId(request, reply, "read");
      if (!ownerId) return;
      const dek = await resolveUserDek(request.server.db, request.server.keyProvider, ownerId);
      const conn = await getConnectionById(request.server.db, dek, request.params.id);
      return toWireConnection(conn);
    },
  );

  app.delete<{ Params: { id: string } }>(
    "/connections/:id",
    { preHandler: requireAuth },
    async (request, reply) => {
      const ownerId = await requireOwnedConnectionId(request, reply, "write");
      if (!ownerId) return;
      await deleteConnection(request.server.db, request.params.id);
      return reply.code(204).send();
    },
  );

  app.post<{ Params: { id: string } }>(
    "/connections/:id/sync-now",
    { preHandler: requireAuth },
    async (request, reply) => {
      const ownerId = await requireOwnedConnectionId(request, reply, "write");
      if (!ownerId) return;
      await request.server.syncQueue.add("sync", { connectionId: request.params.id });
      return reply.code(202).send();
    },
  );

  app.post<{ Params: { id: string } }>(
    "/connections/:id/reauthorize",
    { preHandler: requireAuth },
    async (request, reply) => {
      const ownerId = await requireOwnedConnectionId(request, reply, "write");
      if (!ownerId) return;
      // truelayer OAuth re-consent lands Milestone 7; json_import never needs reauth.
      return reply.code(501).send({
        error: "not_implemented",
        message: "Reauthorization is not yet implemented (TrueLayer OAuth ships Milestone 7).",
      });
    },
  );

  app.get<{ Params: { id: string } }>(
    "/connections/:id/sync-runs",
    { preHandler: requireAuth },
    async (request, reply) => {
      const ownerId = await requireOwnedConnectionId(request, reply, "read");
      if (!ownerId) return;
      return listSyncRunsByConnection(request.server.db, request.params.id);
    },
  );
}

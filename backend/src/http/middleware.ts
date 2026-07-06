import type { FastifyReply, FastifyRequest } from "fastify";
import { resolveSession, SESSION_COOKIE_NAME } from "../auth/session.js";
import { getUserById } from "../repositories/users.repo.js";

const MUTATING_METHODS = new Set(["POST", "PATCH", "PUT", "DELETE"]);
/** Assumption 11 — cheap CSRF mitigation for the cookie-session SPA. */
const CSRF_HEADER_NAME = "x-manifold-client";
const CSRF_HEADER_VALUE = "spa";

/**
 * Global session-resolution hook (system-design.md §5 middleware chain,
 * step 1): resolves the session cookie to a `User`, refreshing
 * `last_active_at`/`idle_expires_at`. Leaves `request.actor = null` for
 * unauthenticated requests — routes that require a session use
 * {@link requireAuth}.
 */
export async function sessionMiddleware(
  request: FastifyRequest,
  _reply: FastifyReply,
): Promise<void> {
  request.actor = null;
  request.sessionId = null;

  const cookieValue = request.cookies[SESSION_COOKIE_NAME];
  if (!cookieValue) return;

  const session = await resolveSession(request.server.db, cookieValue);
  if (!session) return;

  const user = await getUserById(request.server.db, session.user_id);
  if (!user || !user.is_active) return;

  request.sessionId = session.id;
  request.actor = { id: user.id, is_admin: user.is_admin };
}

/** CSRF mitigation (system-design.md §6 Assumption 11): every mutating request must carry the SPA marker header. */
export async function csrfMiddleware(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (!MUTATING_METHODS.has(request.method)) return;
  if (request.headers[CSRF_HEADER_NAME] !== CSRF_HEADER_VALUE) {
    await reply.code(403).send({
      error: "csrf_header_missing",
      message: `Missing or invalid ${CSRF_HEADER_NAME} header on a state-changing request.`,
    });
  }
}

export async function requireAuth(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (!request.actor) {
    await reply.code(401).send({ error: "unauthorized", message: "Authentication required." });
  }
}

/** Admin guard (system-design.md §5 middleware chain, step 2) — applied to `/settings/*` except `GET /settings/instance`. */
export async function requireAdmin(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (!request.actor) {
    await reply.code(401).send({ error: "unauthorized", message: "Authentication required." });
    return;
  }
  if (!request.actor.is_admin) {
    await reply.code(403).send({ error: "forbidden", message: "Admin privileges required." });
  }
}

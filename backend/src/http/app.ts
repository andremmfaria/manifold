import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import type { AppDb } from "../db/index.js";
import type { KeyProvider } from "../crypto/key-provider.js";
import { ensureInstanceSettingsRow } from "../repositories/instance-settings.repo.js";
import { csrfMiddleware, sessionMiddleware } from "./middleware.js";
import { registerAuthRoutes } from "./routes/auth.routes.js";
import { registerMeRoutes } from "./routes/me.routes.js";
import { registerSettingsRoutes } from "./routes/settings.routes.js";
import "./types.js";

export interface BuildAppOptions {
  db: AppDb;
  keyProvider: KeyProvider;
  logger?: boolean;
}

export async function buildApp(opts: BuildAppOptions): Promise<FastifyInstance> {
  const app = Fastify({ logger: opts.logger ?? false });

  app.decorate("db", opts.db);
  app.decorate("keyProvider", opts.keyProvider);

  await app.register(cookie);

  // Middleware chain order per system-design.md §5: session resolution,
  // then (route-scoped) admin guard, then (route-scoped) grant-scope
  // resolver. CSRF runs alongside session resolution, before any handler.
  app.addHook("onRequest", sessionMiddleware);
  app.addHook("onRequest", csrfMiddleware);

  registerAuthRoutes(app);
  registerMeRoutes(app);
  registerSettingsRoutes(app);

  await ensureInstanceSettingsRow(opts.db);

  return app;
}

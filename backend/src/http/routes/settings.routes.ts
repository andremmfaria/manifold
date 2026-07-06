import type { FastifyInstance } from "fastify";
import type { components } from "@manifold/api";
import {
  getInstanceSettings,
  updateInstanceSettingsFields,
} from "../../repositories/instance-settings.repo.js";
import { requireAdmin } from "../middleware.js";

type UpdateInstanceSettingsRequest = components["schemas"]["UpdateInstanceSettingsRequest"];

export function registerSettingsRoutes(app: FastifyInstance): void {
  // Public — the unauthenticated login screen reads this to render
  // bootstrap-vs-login UI (system-design.md §5).
  app.get("/settings/instance", async (request) => {
    const settings = await getInstanceSettings(request.server.db, null);
    return {
      instance_name: settings?.instance_name ?? "Manifold",
      has_admin: settings?.bootstrapped_at != null,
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
}

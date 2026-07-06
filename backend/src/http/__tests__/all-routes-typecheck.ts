import { createManifoldClient } from "@manifold/api";

/**
 * Milestone 6 acceptance criterion: "Every v0 route in §5 exists and
 * type-checks against the generated client (a test file calling every v0
 * endpoint via @manifold/api compiles with `tsc --noEmit`)." This file is
 * never executed (no test runner picks up `.ts` files without a
 * `.test.`/`.spec.` marker) — its only job is to fail `npm run -w backend
 * typecheck` if any route/body/param shape drifts from the compiled
 * OpenAPI contract. Kept in sync with api/v0-routes.txt (31 routes).
 */
const client = createManifoldClient("");

export async function _typecheckAllV0Routes(): Promise<void> {
  await client.GET("/settings/instance");
  await client.PATCH("/settings/instance", { body: { instance_name: "x" } });

  await client.POST("/auth/bootstrap", {
    body: { name: "a", email: "a@example.com", password: "p" },
  });
  await client.POST("/auth/login", { body: { email: "a@example.com", password: "p" } });
  await client.POST("/auth/logout");
  await client.POST("/auth/invites", { body: { email: "a@example.com" } });
  await client.POST("/auth/invites/{token}/accept", {
    params: { path: { token: "t" } },
    body: { name: "a", password: "p" },
  });

  await client.GET("/me");
  await client.PATCH("/me", { body: { name: "a" } });
  await client.DELETE("/me/sessions/{id}", { params: { path: { id: "s1" } } });

  await client.GET("/accounts");
  await client.GET("/accounts/{id}", { params: { path: { id: "a1" } } });
  await client.PATCH("/accounts/{id}", {
    params: { path: { id: "a1" } },
    body: { name: "Renamed", hidden: true },
  });
  await client.GET("/accounts/{id}/balances", { params: { path: { id: "a1" } } });

  await client.GET("/transactions", { params: { query: { status: "SETTLED" } } });
  await client.GET("/transactions/{id}", { params: { path: { id: "t1" } } });

  await client.GET("/connections");
  await client.POST("/connections", {
    body: {
      provider: "json_import",
      display_name: "d",
      source: { kind: "file", filename: "f.json", content_base64: "" },
    },
  });
  await client.GET("/connections/{id}", { params: { path: { id: "c1" } } });
  await client.DELETE("/connections/{id}", { params: { path: { id: "c1" } } });
  await client.POST("/connections/{id}/sync-now", { params: { path: { id: "c1" } } });
  await client.POST("/connections/{id}/reauthorize", { params: { path: { id: "c1" } } });
  await client.GET("/connections/{id}/sync-runs", { params: { path: { id: "c1" } } });

  await client.GET("/settings/users");
  await client.POST("/settings/users", { body: { email: "a@example.com" } });
  await client.PATCH("/settings/users/{id}", {
    params: { path: { id: "u1" } },
    body: { is_admin: false },
  });
  await client.DELETE("/settings/users/{id}", { params: { path: { id: "u1" } } });

  await client.GET("/settings/security-policy");
  await client.PATCH("/settings/security-policy", {
    body: {
      session_idle_timeout_minutes: 30,
      password_policy: {
        min_length: 12,
        require_uppercase: true,
        require_number: true,
        require_symbol: false,
      },
    },
  });

  await client.GET("/settings/providers");
  await client.PATCH("/settings/providers", {
    body: { provider: "truelayer", client_id: "id", client_secret: "secret" },
  });
}

import { afterEach, describe, expect, it } from "vitest";
import { createTestApp, withCsrf } from "./test-app.js";

async function bootstrapAdmin(app: Awaited<ReturnType<typeof createTestApp>>["app"]) {
  const res = await app.inject({
    method: "POST",
    url: "/auth/bootstrap",
    headers: withCsrf(),
    payload: {
      name: "Admin",
      email: "admin@example.com",
      password: "correct horse battery staple",
    },
  });
  return {
    cookie: res.cookies.find((c) => c.name === "manifold_session")!.value,
    userId: res.json().user.id as string,
  };
}

async function inviteAndAccept(
  app: Awaited<ReturnType<typeof createTestApp>>["app"],
  adminCookie: string,
  email: string,
) {
  const inviteRes = await app.inject({
    method: "POST",
    url: "/settings/users",
    headers: withCsrf(),
    cookies: { manifold_session: adminCookie },
    payload: { email },
  });
  const acceptUrl: string = inviteRes.json().accept_url;
  const token = acceptUrl.split("/auth/invites/")[1]!.split("/accept")[0]!;
  const acceptRes = await app.inject({
    method: "POST",
    url: `/auth/invites/${token}/accept`,
    headers: withCsrf(),
    payload: { name: "Member", password: "another correct horse battery staple" },
  });
  return {
    cookie: acceptRes.cookies.find((c) => c.name === "manifold_session")!.value,
    userId: acceptRes.json().user.id as string,
  };
}

describe("/settings/* admin gate", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  afterEach(() => ctx?.close());

  it("non-admin gets 403 on every /settings/* route except GET /settings/instance", async () => {
    ctx = await createTestApp();
    const { cookie: adminCookie } = await bootstrapAdmin(ctx.app);
    const { cookie: memberCookie, userId: memberId } = await inviteAndAccept(
      ctx.app,
      adminCookie,
      "member@example.com",
    );

    const publicGet = await ctx.app.inject({ method: "GET", url: "/settings/instance" });
    expect(publicGet.statusCode).toBe(200);

    const cases: [string, string, Record<string, unknown>?][] = [
      ["PATCH", "/settings/instance", { instance_name: "x" }],
      ["GET", "/settings/users"],
      ["POST", "/settings/users", { email: "x@example.com" }],
      ["PATCH", `/settings/users/${memberId}`, { is_admin: true }],
      ["DELETE", `/settings/users/${memberId}`],
      ["GET", "/settings/security-policy"],
      [
        "PATCH",
        "/settings/security-policy",
        { session_idle_timeout_minutes: 10, password_policy: {} },
      ],
      ["GET", "/settings/providers"],
      ["PATCH", "/settings/providers", { provider: "truelayer", client_id: "x" }],
    ];

    for (const [method, url, payload] of cases) {
      const res = await ctx.app.inject({
        method: method as "GET" | "POST" | "PATCH" | "DELETE",
        url,
        headers: withCsrf(),
        cookies: { manifold_session: memberCookie },
        payload,
      });
      expect(res.statusCode, `${method} ${url} should 403 for non-admin`).toBe(403);
    }
  });
});

describe("/settings/users", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  afterEach(() => ctx?.close());

  it("admin can list users and invite a new one", async () => {
    ctx = await createTestApp();
    const { cookie: adminCookie } = await bootstrapAdmin(ctx.app);
    await inviteAndAccept(ctx.app, adminCookie, "member@example.com");

    const listRes = await ctx.app.inject({
      method: "GET",
      url: "/settings/users",
      cookies: { manifold_session: adminCookie },
    });
    expect(listRes.statusCode).toBe(200);
    const users = listRes.json();
    expect(users).toHaveLength(2);
    expect(users.every((u: Record<string, unknown>) => !("password_hash" in u)));
  });

  it("rejects removing Admin privileges from the last active Admin", async () => {
    ctx = await createTestApp();
    const { cookie: adminCookie, userId: adminId } = await bootstrapAdmin(ctx.app);

    const patchRes = await ctx.app.inject({
      method: "PATCH",
      url: `/settings/users/${adminId}`,
      headers: withCsrf(),
      cookies: { manifold_session: adminCookie },
      payload: { is_admin: false },
    });
    expect(patchRes.statusCode).toBe(409);

    const deleteRes = await ctx.app.inject({
      method: "DELETE",
      url: `/settings/users/${adminId}`,
      headers: withCsrf(),
      cookies: { manifold_session: adminCookie },
    });
    expect(deleteRes.statusCode).toBe(409);
  });

  it("allows removing admin from one of two admins", async () => {
    ctx = await createTestApp();
    const { cookie: adminCookie } = await bootstrapAdmin(ctx.app);
    const { userId: secondId } = await inviteAndAccept(ctx.app, adminCookie, "second@example.com");

    // Promote the second user to Admin first.
    await ctx.app.inject({
      method: "PATCH",
      url: `/settings/users/${secondId}`,
      headers: withCsrf(),
      cookies: { manifold_session: adminCookie },
      payload: { is_admin: true },
    });

    const demote = await ctx.app.inject({
      method: "PATCH",
      url: `/settings/users/${secondId}`,
      headers: withCsrf(),
      cookies: { manifold_session: adminCookie },
      payload: { is_admin: false },
    });
    expect(demote.statusCode).toBe(200);
    expect(demote.json().is_admin).toBe(false);
  });
});

describe("/settings/security-policy", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  afterEach(() => ctx?.close());

  it("admin can read and update the security policy", async () => {
    ctx = await createTestApp();
    const { cookie: adminCookie } = await bootstrapAdmin(ctx.app);

    const patchRes = await ctx.app.inject({
      method: "PATCH",
      url: "/settings/security-policy",
      headers: withCsrf(),
      cookies: { manifold_session: adminCookie },
      payload: {
        session_idle_timeout_minutes: 15,
        password_policy: {
          min_length: 16,
          require_uppercase: true,
          require_number: true,
          require_symbol: true,
        },
      },
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json().session_idle_timeout_minutes).toBe(15);

    // The public instance endpoint reflects the new timeout immediately.
    const publicGet = await ctx.app.inject({ method: "GET", url: "/settings/instance" });
    expect(publicGet.json().session_idle_timeout_minutes).toBe(15);
  });
});

describe("/settings/providers", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  afterEach(() => ctx?.close());

  it("never exposes ciphertext/secret material — only { provider, configured }", async () => {
    ctx = await createTestApp();
    const { cookie: adminCookie } = await bootstrapAdmin(ctx.app);

    const before = await ctx.app.inject({
      method: "GET",
      url: "/settings/providers",
      cookies: { manifold_session: adminCookie },
    });
    expect(before.json()).toEqual([
      { provider: "json_import", configured: true },
      { provider: "truelayer", configured: false },
    ]);

    const patchRes = await ctx.app.inject({
      method: "PATCH",
      url: "/settings/providers",
      headers: withCsrf(),
      cookies: { manifold_session: adminCookie },
      payload: { provider: "truelayer", client_id: "sandbox-id", client_secret: "sandbox-secret" },
    });
    expect(patchRes.statusCode).toBe(200);
    const body = patchRes.json();
    expect(body).toEqual({ provider: "truelayer", configured: true });
    expect(JSON.stringify(body)).not.toContain("sandbox-secret");

    const after = await ctx.app.inject({
      method: "GET",
      url: "/settings/providers",
      cookies: { manifold_session: adminCookie },
    });
    expect(after.json()).toContainEqual({ provider: "truelayer", configured: true });
  });
});

describe("PATCH /accounts/{id}", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  afterEach(() => ctx?.close());

  it("renames and hides an account the caller owns", async () => {
    ctx = await createTestApp();
    const { cookie: adminCookie } = await bootstrapAdmin(ctx.app);

    const createRes = await ctx.app.inject({
      method: "POST",
      url: "/connections",
      headers: withCsrf(),
      cookies: { manifold_session: adminCookie },
      payload: {
        provider: "json_import",
        display_name: "Import",
        source: {
          kind: "file",
          filename: "f.json",
          content_base64: Buffer.from(
            JSON.stringify({
              accounts: [{ external_id: "a1", name: "Current", type: "current", currency: "GBP" }],
              transactions: [],
            }),
          ).toString("base64"),
        },
      },
    });
    expect(createRes.statusCode).toBe(201);
    const connectionId = createRes.json().id as string;

    // createTestApp() defaults to a fake queue (no live worker) — process
    // the enqueued sync directly, same pattern as transactions.test.ts.
    const { registerV0Providers } = await import("../../providers/bootstrap.js");
    const { getProvider } = await import("../../providers/registry.js");
    const { getConnectionOwnerId } = await import("../../repositories/connections.repo.js");
    const { resolveUserDek } = await import("../actor-dek.js");
    registerV0Providers();
    const ownerId = (await getConnectionOwnerId(ctx.db, connectionId))!;
    const dek = await resolveUserDek(ctx.db, ctx.app.keyProvider, ownerId);
    await getProvider("json_import").sync(connectionId, { db: ctx.db, dek });

    const listRes = await ctx.app.inject({
      method: "GET",
      url: "/accounts",
      cookies: { manifold_session: adminCookie },
    });
    const accounts: Array<{ id: string }> = listRes.json();
    expect(accounts.length).toBeGreaterThan(0);
    const accountId = accounts[0]!.id;

    const patchRes = await ctx.app.inject({
      method: "PATCH",
      url: `/accounts/${accountId}`,
      headers: withCsrf(),
      cookies: { manifold_session: adminCookie },
      payload: { name: "Renamed Current", hidden: true },
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json().name).toBe("Renamed Current");
    expect(patchRes.json().hidden).toBe(true);
  });
});

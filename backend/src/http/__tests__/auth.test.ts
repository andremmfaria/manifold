import { afterEach, describe, expect, it } from "vitest";
import { createTestApp, withCsrf } from "./test-app.js";

describe("POST /auth/bootstrap", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  afterEach(() => ctx?.close());

  it("first registration becomes Admin", async () => {
    ctx = await createTestApp();
    const res = await ctx.app.inject({
      method: "POST",
      url: "/auth/bootstrap",
      headers: withCsrf(),
      payload: {
        name: "Admin User",
        email: "admin@example.com",
        password: "correct horse battery staple",
      },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.user.is_admin).toBe(true);
    expect(body.user.email).toBe("admin@example.com");
    expect(body.user.password_hash).toBeUndefined();
  });

  it("a second bootstrap attempt is rejected with 409", async () => {
    ctx = await createTestApp();
    await ctx.app.inject({
      method: "POST",
      url: "/auth/bootstrap",
      headers: withCsrf(),
      payload: {
        name: "First Admin",
        email: "first@example.com",
        password: "correct horse battery staple",
      },
    });
    const second = await ctx.app.inject({
      method: "POST",
      url: "/auth/bootstrap",
      headers: withCsrf(),
      payload: {
        name: "Second Admin",
        email: "second@example.com",
        password: "correct horse battery staple",
      },
    });
    expect(second.statusCode).toBe(409);
  });

  it("concurrent double-bootstrap resolves to exactly one Admin, one 409", async () => {
    ctx = await createTestApp();
    const fire = () =>
      ctx.app.inject({
        method: "POST",
        url: "/auth/bootstrap",
        headers: withCsrf(),
        payload: {
          name: "Racer",
          email: `racer-${Math.random()}@example.com`,
          password: "correct horse battery staple",
        },
      });
    const [a, b] = await Promise.all([fire(), fire()]);
    const codes = [a.statusCode, b.statusCode].sort();
    expect(codes).toEqual([200, 409]);
  });

  it("rejects a mutating request missing the CSRF header", async () => {
    ctx = await createTestApp();
    const res = await ctx.app.inject({
      method: "POST",
      url: "/auth/bootstrap",
      payload: {
        name: "No CSRF",
        email: "nocsrf@example.com",
        password: "correct horse battery staple",
      },
    });
    expect(res.statusCode).toBe(403);
  });
});

describe("POST /auth/login", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  afterEach(() => ctx?.close());

  async function bootstrap() {
    return ctx.app.inject({
      method: "POST",
      url: "/auth/bootstrap",
      headers: withCsrf(),
      payload: {
        name: "Admin",
        email: "admin@example.com",
        password: "correct horse battery staple",
      },
    });
  }

  it("succeeds with correct credentials and sets a session cookie", async () => {
    ctx = await createTestApp();
    await bootstrap();
    const res = await ctx.app.inject({
      method: "POST",
      url: "/auth/login",
      headers: withCsrf(),
      payload: { email: "admin@example.com", password: "correct horse battery staple" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.cookies.some((c) => c.name === "manifold_session")).toBe(true);
  });

  it("fails with wrong password", async () => {
    ctx = await createTestApp();
    await bootstrap();
    const res = await ctx.app.inject({
      method: "POST",
      url: "/auth/login",
      headers: withCsrf(),
      payload: { email: "admin@example.com", password: "wrong password" },
    });
    expect(res.statusCode).toBe(401);
  });

  it("fails for a nonexistent email", async () => {
    ctx = await createTestApp();
    await bootstrap();
    const res = await ctx.app.inject({
      method: "POST",
      url: "/auth/login",
      headers: withCsrf(),
      payload: { email: "nobody@example.com", password: "correct horse battery staple" },
    });
    expect(res.statusCode).toBe(401);
  });
});

describe("session revocation", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  afterEach(() => ctx?.close());

  it("a revoked session cookie is rejected on the next request (401)", async () => {
    ctx = await createTestApp();
    const bootstrapRes = await ctx.app.inject({
      method: "POST",
      url: "/auth/bootstrap",
      headers: withCsrf(),
      payload: {
        name: "Admin",
        email: "admin@example.com",
        password: "correct horse battery staple",
      },
    });
    const cookie = bootstrapRes.cookies.find((c) => c.name === "manifold_session")!.value;

    const meBefore = await ctx.app.inject({
      method: "GET",
      url: "/me",
      cookies: { manifold_session: cookie },
    });
    expect(meBefore.statusCode).toBe(200);

    const logout = await ctx.app.inject({
      method: "POST",
      url: "/auth/logout",
      headers: withCsrf(),
      cookies: { manifold_session: cookie },
    });
    expect(logout.statusCode).toBe(204);

    const meAfter = await ctx.app.inject({
      method: "GET",
      url: "/me",
      cookies: { manifold_session: cookie },
    });
    expect(meAfter.statusCode).toBe(401);
  });
});

describe("invites", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  afterEach(() => ctx?.close());

  it("admin can issue an invite; invitee can accept it and signs in as non-admin", async () => {
    ctx = await createTestApp();
    const bootstrapRes = await ctx.app.inject({
      method: "POST",
      url: "/auth/bootstrap",
      headers: withCsrf(),
      payload: {
        name: "Admin",
        email: "admin@example.com",
        password: "correct horse battery staple",
      },
    });
    const adminCookie = bootstrapRes.cookies.find((c) => c.name === "manifold_session")!.value;

    const inviteRes = await ctx.app.inject({
      method: "POST",
      url: "/auth/invites",
      headers: withCsrf(),
      cookies: { manifold_session: adminCookie },
      payload: { email: "invitee@example.com" },
    });
    expect(inviteRes.statusCode).toBe(200);
    const acceptUrl: string = inviteRes.json().accept_url;
    const token = acceptUrl.split("/auth/invites/")[1]!.split("/accept")[0]!;

    const acceptRes = await ctx.app.inject({
      method: "POST",
      url: `/auth/invites/${token}/accept`,
      headers: withCsrf(),
      payload: { name: "Invitee", password: "another correct horse battery staple" },
    });
    expect(acceptRes.statusCode).toBe(200);
    expect(acceptRes.json().user.is_admin).toBe(false);
  });

  it("a non-admin cannot create invites", async () => {
    ctx = await createTestApp();
    const bootstrapRes = await ctx.app.inject({
      method: "POST",
      url: "/auth/bootstrap",
      headers: withCsrf(),
      payload: {
        name: "Admin",
        email: "admin@example.com",
        password: "correct horse battery staple",
      },
    });
    const adminCookie = bootstrapRes.cookies.find((c) => c.name === "manifold_session")!.value;
    const inviteRes = await ctx.app.inject({
      method: "POST",
      url: "/auth/invites",
      headers: withCsrf(),
      cookies: { manifold_session: adminCookie },
      payload: { email: "invitee2@example.com" },
    });
    const acceptUrl: string = inviteRes.json().accept_url;
    const token = acceptUrl.split("/auth/invites/")[1]!.split("/accept")[0]!;
    const acceptRes = await ctx.app.inject({
      method: "POST",
      url: `/auth/invites/${token}/accept`,
      headers: withCsrf(),
      payload: { name: "Invitee2", password: "another correct horse battery staple" },
    });
    const inviteeCookie = acceptRes.cookies.find((c) => c.name === "manifold_session")!.value;

    const forbidden = await ctx.app.inject({
      method: "POST",
      url: "/auth/invites",
      headers: withCsrf(),
      cookies: { manifold_session: inviteeCookie },
      payload: { email: "someone-else@example.com" },
    });
    expect(forbidden.statusCode).toBe(403);
  });
});

describe("GET/PATCH /settings/instance admin gate", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  afterEach(() => ctx?.close());

  it("GET is public and reflects has_admin", async () => {
    ctx = await createTestApp();
    const before = await ctx.app.inject({ method: "GET", url: "/settings/instance" });
    expect(before.statusCode).toBe(200);
    expect(before.json().has_admin).toBe(false);

    await ctx.app.inject({
      method: "POST",
      url: "/auth/bootstrap",
      headers: withCsrf(),
      payload: {
        name: "Admin",
        email: "admin@example.com",
        password: "correct horse battery staple",
      },
    });

    const after = await ctx.app.inject({ method: "GET", url: "/settings/instance" });
    expect(after.json().has_admin).toBe(true);
  });

  it("PATCH is rejected for a non-admin session and allowed for Admin", async () => {
    ctx = await createTestApp();
    const bootstrapRes = await ctx.app.inject({
      method: "POST",
      url: "/auth/bootstrap",
      headers: withCsrf(),
      payload: {
        name: "Admin",
        email: "admin@example.com",
        password: "correct horse battery staple",
      },
    });
    const adminCookie = bootstrapRes.cookies.find((c) => c.name === "manifold_session")!.value;

    const inviteRes = await ctx.app.inject({
      method: "POST",
      url: "/auth/invites",
      headers: withCsrf(),
      cookies: { manifold_session: adminCookie },
      payload: { email: "member@example.com" },
    });
    const acceptUrl: string = inviteRes.json().accept_url;
    const token = acceptUrl.split("/auth/invites/")[1]!.split("/accept")[0]!;
    const acceptRes = await ctx.app.inject({
      method: "POST",
      url: `/auth/invites/${token}/accept`,
      headers: withCsrf(),
      payload: { name: "Member", password: "another correct horse battery staple" },
    });
    const memberCookie = acceptRes.cookies.find((c) => c.name === "manifold_session")!.value;

    const asMember = await ctx.app.inject({
      method: "PATCH",
      url: "/settings/instance",
      headers: withCsrf(),
      cookies: { manifold_session: memberCookie },
      payload: { instance_name: "Hacked" },
    });
    expect(asMember.statusCode).toBe(403);

    const asAdmin = await ctx.app.inject({
      method: "PATCH",
      url: "/settings/instance",
      headers: withCsrf(),
      cookies: { manifold_session: adminCookie },
      payload: { instance_name: "Rivera Household" },
    });
    expect(asAdmin.statusCode).toBe(200);
    expect(asAdmin.json().instance_name).toBe("Rivera Household");
  });
});

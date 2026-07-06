import { afterEach, describe, expect, it } from "vitest";
import { createTestApp, createFakeSyncQueue, withCsrf } from "./test-app.js";

async function bootstrapAndLogin(app: Awaited<ReturnType<typeof createTestApp>>["app"]) {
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
  const cookie = res.cookies.find((c) => c.name === "manifold_session")!.value;
  return { cookie, userId: res.json().user.id as string };
}

function fixturePayload() {
  const fixture = {
    accounts: [{ external_id: "acc-1", name: "Current", type: "current", currency: "GBP" }],
    transactions: [
      {
        external_id: "tx-1",
        account_external_id: "acc-1",
        posted_at: "2026-07-01T00:00:00.000Z",
        merchant: "Tesco",
        description: "Groceries",
        amount: -12.5,
        currency: "GBP",
        status: "SETTLED",
      },
    ],
  };
  return {
    provider: "json_import" as const,
    display_name: "My Import",
    source: {
      kind: "file" as const,
      filename: "fixture.json",
      content_base64: Buffer.from(JSON.stringify(fixture), "utf8").toString("base64"),
    },
  };
}

describe("POST /connections", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  afterEach(() => ctx?.close());

  it("returns 201 immediately and enqueues a sync job — never processes synchronously", async () => {
    const fakeQueue = createFakeSyncQueue();
    ctx = await createTestApp(fakeQueue);
    const { cookie } = await bootstrapAndLogin(ctx.app);

    const res = await ctx.app.inject({
      method: "POST",
      url: "/connections",
      headers: withCsrf(),
      cookies: { manifold_session: cookie },
      payload: fixturePayload(),
    });

    expect(res.statusCode).toBe(201);
    expect(res.json().provider).toBe("json_import");
    expect(res.json().credentials_ciphertext).toBeUndefined();
    // The job was enqueued, not processed inline (the fake queue never runs a worker).
    expect(fakeQueue.added).toHaveLength(1);
    expect(fakeQueue.added[0]!.connectionId).toBe(res.json().id);
  });

  it("rejects a truelayer connection body in v0 (registry entry exists, no route wiring yet)", async () => {
    ctx = await createTestApp();
    const { cookie } = await bootstrapAndLogin(ctx.app);
    const res = await ctx.app.inject({
      method: "POST",
      url: "/connections",
      headers: withCsrf(),
      cookies: { manifold_session: cookie },
      payload: { provider: "truelayer", display_name: "Revolut" },
    });
    expect(res.statusCode).toBe(400);
  });

  it("a second user cannot see or delete the first user's connection", async () => {
    ctx = await createTestApp();
    const { cookie: adminCookie } = await bootstrapAndLogin(ctx.app);

    const createRes = await ctx.app.inject({
      method: "POST",
      url: "/connections",
      headers: withCsrf(),
      cookies: { manifold_session: adminCookie },
      payload: fixturePayload(),
    });
    const connectionId = createRes.json().id as string;

    const inviteRes = await ctx.app.inject({
      method: "POST",
      url: "/auth/invites",
      headers: withCsrf(),
      cookies: { manifold_session: adminCookie },
      payload: { email: "other@example.com" },
    });
    const acceptUrl: string = inviteRes.json().accept_url;
    const token = acceptUrl.split("/auth/invites/")[1]!.split("/accept")[0]!;
    const acceptRes = await ctx.app.inject({
      method: "POST",
      url: `/auth/invites/${token}/accept`,
      headers: withCsrf(),
      payload: { name: "Other User", password: "another correct horse battery staple" },
    });
    const otherCookie = acceptRes.cookies.find((c) => c.name === "manifold_session")!.value;

    const getAsOther = await ctx.app.inject({
      method: "GET",
      url: `/connections/${connectionId}`,
      cookies: { manifold_session: otherCookie },
    });
    expect(getAsOther.statusCode).toBe(404);

    const deleteAsOther = await ctx.app.inject({
      method: "DELETE",
      url: `/connections/${connectionId}`,
      headers: withCsrf(),
      cookies: { manifold_session: otherCookie },
    });
    expect(deleteAsOther.statusCode).toBe(404);

    const listAsOther = await ctx.app.inject({
      method: "GET",
      url: "/connections",
      cookies: { manifold_session: otherCookie },
    });
    expect(listAsOther.json()).toEqual([]);
  });
});

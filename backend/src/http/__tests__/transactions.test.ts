import { afterEach, describe, expect, it } from "vitest";
import { createTestApp, withCsrf } from "./test-app.js";
import { jsonImportProvider } from "../../providers/json-import/index.js";
import { getConnectionOwnerId } from "../../repositories/connections.repo.js";
import { resolveUserDek } from "../actor-dek.js";

function fixturePayload(merchant: string) {
  const fixture = {
    accounts: [{ external_id: "acc-1", name: "Current", type: "current", currency: "GBP" }],
    transactions: [
      {
        external_id: "tx-1",
        account_external_id: "acc-1",
        posted_at: "2026-07-01T00:00:00.000Z",
        merchant,
        description: "desc",
        amount: -12.5,
        currency: "GBP",
        status: "SETTLED",
      },
    ],
  };
  return {
    provider: "json_import" as const,
    display_name: "Import",
    source: {
      kind: "file" as const,
      filename: "fixture.json",
      content_base64: Buffer.from(JSON.stringify(fixture), "utf8").toString("base64"),
    },
  };
}

describe("GET /transactions — cross-user isolation (Milestone 4, extends Milestone 3's harness)", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  afterEach(() => ctx?.close());

  it("returns decrypted values for the owner; a different user's session sees none of them", async () => {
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

    const createRes = await ctx.app.inject({
      method: "POST",
      url: "/connections",
      headers: withCsrf(),
      cookies: { manifold_session: adminCookie },
      payload: fixturePayload("Admin's Secret Merchant"),
    });
    const connectionId = createRes.json().id as string;

    // Process the sync directly (no live worker in this HTTP-layer test —
    // the queue/BullMQ pipeline itself is covered by sync-worker.test.ts).
    const ownerId = (await getConnectionOwnerId(ctx.db, connectionId))!;
    const dek = await resolveUserDek(ctx.db, ctx.app.keyProvider, ownerId);
    await jsonImportProvider.sync(connectionId, { db: ctx.db, dek });

    const asAdmin = await ctx.app.inject({
      method: "GET",
      url: "/transactions",
      cookies: { manifold_session: adminCookie },
    });
    expect(asAdmin.json()).toHaveLength(1);
    expect(asAdmin.json()[0].merchant).toBe("Admin's Secret Merchant");

    // Second user, invited by admin — must see none of admin's transactions.
    const inviteRes = await ctx.app.inject({
      method: "POST",
      url: "/auth/invites",
      headers: withCsrf(),
      cookies: { manifold_session: adminCookie },
      payload: { email: "second@example.com" },
    });
    const acceptUrl: string = inviteRes.json().accept_url;
    const token = acceptUrl.split("/auth/invites/")[1]!.split("/accept")[0]!;
    const acceptRes = await ctx.app.inject({
      method: "POST",
      url: `/auth/invites/${token}/accept`,
      headers: withCsrf(),
      payload: { name: "Second", password: "another correct horse battery staple" },
    });
    const secondCookie = acceptRes.cookies.find((c) => c.name === "manifold_session")!.value;

    const asSecond = await ctx.app.inject({
      method: "GET",
      url: "/transactions",
      cookies: { manifold_session: secondCookie },
    });
    expect(asSecond.json()).toEqual([]);

    const txId = asAdmin.json()[0].id as string;
    const secondGetById = await ctx.app.inject({
      method: "GET",
      url: `/transactions/${txId}`,
      cookies: { manifold_session: secondCookie },
    });
    expect(secondGetById.statusCode).toBe(404);
  });
});

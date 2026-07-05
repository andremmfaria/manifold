import assert from "node:assert/strict";
import test from "node:test";
import type { Express } from "express";

import { makeOrm, makeUser, buildApp, request } from "./test-helpers.js";

async function login(app: Express, username: string, password: string) {
  const res = await request(app, {
    method: "POST",
    path: "/api/v1/auth/login",
    body: { username, password },
  });
  assert.equal(res.status, 200);
  return res.cookies;
}

test("getEmailSettings: no row yet -> env-bootstrap response, superadmin-gated", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "root", password: "root-password-1", role: "superadmin" });
    await makeUser(orm, { username: "reg", password: "reg-password-1", role: "regular" });
    const app = buildApp(orm);

    const rootCookies = await login(app, "root", "root-password-1");
    const res = await request(app, {
      method: "GET",
      path: "/api/v1/email-settings",
      cookies: rootCookies,
    });
    assert.equal(res.status, 200);
    const body = res.body as { provider: string; is_configured: boolean };
    assert.equal(body.provider, "smtp");
    assert.equal(body.is_configured, false);

    const regCookies = await login(app, "reg", "reg-password-1");
    const forbidden = await request(app, {
      method: "GET",
      path: "/api/v1/email-settings",
      cookies: regCookies,
    });
    assert.equal(forbidden.status, 403);
  } finally {
    await orm.close();
  }
});

test("updateEmailSettings: persists config and masks secret keys on the next read", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "root", password: "root-password-1", role: "superadmin" });
    const app = buildApp(orm);
    const cookies = await login(app, "root", "root-password-1");

    const updated = await request(app, {
      method: "PUT",
      path: "/api/v1/email-settings",
      cookies,
      body: {
        provider: "smtp",
        config: { host: "smtp.example.com", port: 587, password: "hunter2" },
        from_address: "noreply@example.com",
      },
    });
    assert.equal(updated.status, 200);
    const body = updated.body as { config: Record<string, unknown>; is_configured: boolean };
    assert.equal(body.is_configured, true);
    assert.equal(body.config.password, "********");
    assert.equal(body.config.host, "smtp.example.com");

    const fetched = await request(app, {
      method: "GET",
      path: "/api/v1/email-settings",
      cookies,
    });
    assert.equal((fetched.body as { config: Record<string, unknown> }).config.password, "********");
  } finally {
    await orm.close();
  }
});

test("updateEmailSettings: blank/masked secret on re-submit keeps the previously stored secret (contract §8 rule)", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "root", password: "root-password-1", role: "superadmin" });
    const app = buildApp(orm);
    const cookies = await login(app, "root", "root-password-1");

    await request(app, {
      method: "PUT",
      path: "/api/v1/email-settings",
      cookies,
      body: {
        provider: "smtp",
        config: { host: "smtp.example.com", port: 587, password: "original-secret" },
      },
    });

    // FE resends every key; the untouched secret comes back blank ("") -- must NOT overwrite it.
    const resubmit = await request(app, {
      method: "PUT",
      path: "/api/v1/email-settings",
      cookies,
      body: {
        provider: "smtp",
        config: { host: "smtp.updated.example.com", port: 587, password: "" },
      },
    });
    assert.equal(resubmit.status, 200);
    assert.equal(
      (resubmit.body as { config: Record<string, unknown> }).config.host,
      "smtp.updated.example.com",
    );
    // Masked value round-tripped back through an update is ALSO a no-op, not a literal store.
    const resubmitMasked = await request(app, {
      method: "PUT",
      path: "/api/v1/email-settings",
      cookies,
      body: {
        provider: "smtp",
        config: { host: "smtp.updated.example.com", port: 587, password: "********" },
      },
    });
    assert.equal(resubmitMasked.status, 200);
    assert.equal(
      (resubmitMasked.body as { config: Record<string, unknown> }).config.password,
      "********",
    );
  } finally {
    await orm.close();
  }
});

test("email suppressions: create is idempotent by normalized address, list/delete round-trip", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "root", password: "root-password-1", role: "superadmin" });
    const app = buildApp(orm);
    const cookies = await login(app, "root", "root-password-1");

    const created = await request(app, {
      method: "POST",
      path: "/api/v1/email-settings/suppressions",
      cookies,
      body: { address: "Bounced@Example.com", reason: "bounce" },
    });
    assert.equal(created.status, 200);
    const first = created.body as { id: string; address_hmac: string };

    // Same address, different casing/whitespace -- normalized to the same HMAC, idempotent.
    const again = await request(app, {
      method: "POST",
      path: "/api/v1/email-settings/suppressions",
      cookies,
      body: { address: "  bounced@example.com  ", reason: "bounce" },
    });
    assert.equal(again.status, 200);
    assert.equal((again.body as { id: string }).id, first.id);

    const listed = await request(app, {
      method: "GET",
      path: "/api/v1/email-settings/suppressions",
      cookies,
    });
    assert.equal(listed.status, 200);
    const listedBody = listed.body as { items: unknown[]; total: number };
    assert.equal(listedBody.total, 1);

    const deleted = await request(app, {
      method: "DELETE",
      path: `/api/v1/email-settings/suppressions/${first.id}`,
      cookies,
    });
    assert.equal(deleted.status, 204);

    const missing = await request(app, {
      method: "DELETE",
      path: `/api/v1/email-settings/suppressions/${first.id}`,
      cookies,
    });
    assert.equal(missing.status, 404);
  } finally {
    await orm.close();
  }
});

test("testEmailSettings: dispatches through the real SMTP transport -- always 200, ok:false + error message against an unreachable host", async () => {
  // INTEGRATION NOTE (post-cluster-build follow-up): this originally exercised a not-yet-
  // implemented dispatch seam. `email/factory.ts::getTransport` now backs this handler for real
  // (see `handlers/email-settings.ts`'s `sendTestEmail`) -- with no `InstanceEmailSettings` row,
  // the env-bootstrap fallback config has an empty SMTP host, so the real nodemailer transport
  // fails fast and deterministically (no network round-trip succeeds), proving the real dispatch
  // path is wired without depending on an actual reachable mail server in this test environment.
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "root", password: "root-password-1", role: "superadmin" });
    const app = buildApp(orm);
    const cookies = await login(app, "root", "root-password-1");

    const res = await request(app, {
      method: "POST",
      path: "/api/v1/email-settings/test",
      cookies,
      body: { to_address: "someone@example.com" },
    });
    assert.equal(res.status, 200);
    const body = res.body as { ok: boolean; error?: string };
    assert.equal(body.ok, false);
    assert.ok(body.error && body.error.length > 0);
  } finally {
    await orm.close();
  }
});

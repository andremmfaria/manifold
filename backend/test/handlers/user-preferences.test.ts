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

test("getUserPreferences: no row yet -> config defaults, no updated_at", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "kelly", password: "kelly-password-1" });
    const app = buildApp(orm);
    const cookies = await login(app, "kelly", "kelly-password-1");

    const res = await request(app, {
      method: "GET",
      path: "/api/v1/users/me/preferences",
      cookies,
    });
    assert.equal(res.status, 200);
    const body = res.body as {
      currency: string;
      default_page: string;
      date_format: string;
      number_format: string;
      updated_at?: string;
    };
    assert.equal(body.currency, "GBP");
    assert.equal(body.default_page, "overview");
    assert.equal(body.date_format, "iso");
    assert.equal(body.number_format, "comma_group_period_decimal");
    assert.equal(body.updated_at, undefined);
  } finally {
    await orm.close();
  }
});

test("updateUserPreferences: creates the row on first PATCH, partial patch on second", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "liam", password: "liam-password-1" });
    const app = buildApp(orm);
    const cookies = await login(app, "liam", "liam-password-1");

    const first = await request(app, {
      method: "PATCH",
      path: "/api/v1/users/me/preferences",
      cookies,
      body: { currency: "USD", default_page: "transactions" },
    });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const firstBody = first.body as {
      currency: string;
      default_page: string;
      date_format: string;
      number_format: string;
      updated_at?: string;
    };
    assert.equal(firstBody.currency, "USD");
    assert.equal(firstBody.default_page, "transactions");
    // Untouched fields fall back to the same defaults as the no-row-yet GET response.
    assert.equal(firstBody.date_format, "iso");
    assert.equal(firstBody.number_format, "comma_group_period_decimal");
    assert.ok(firstBody.updated_at);

    // Partial second patch -- only date_format changes, currency/default_page from the first
    // patch must survive untouched (proves this is a real partial update, not a full overwrite).
    const second = await request(app, {
      method: "PATCH",
      path: "/api/v1/users/me/preferences",
      cookies,
      body: { date_format: "uk" },
    });
    assert.equal(second.status, 200);
    const secondBody = second.body as { currency: string; default_page: string; date_format: string };
    assert.equal(secondBody.currency, "USD");
    assert.equal(secondBody.default_page, "transactions");
    assert.equal(secondBody.date_format, "uk");

    const fetched = await request(app, {
      method: "GET",
      path: "/api/v1/users/me/preferences",
      cookies,
    });
    assert.equal((fetched.body as { date_format: string }).date_format, "uk");
  } finally {
    await orm.close();
  }
});

test("updateUserPreferences: two different users' preferences are fully independent", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "mia", password: "mia-password-1" });
    await makeUser(orm, { username: "noah", password: "noah-password-1" });
    const app = buildApp(orm);
    const miaCookies = await login(app, "mia", "mia-password-1");
    const noahCookies = await login(app, "noah", "noah-password-1");

    await request(app, {
      method: "PATCH",
      path: "/api/v1/users/me/preferences",
      cookies: miaCookies,
      body: { currency: "EUR" },
    });

    const noahPrefs = await request(app, {
      method: "GET",
      path: "/api/v1/users/me/preferences",
      cookies: noahCookies,
    });
    assert.equal((noahPrefs.body as { currency: string }).currency, "GBP");
  } finally {
    await orm.close();
  }
});

import path from "node:path";
import { test, expect } from "@playwright/test";

// e2e/*.spec.ts files load as CJS under this repo's root package.json (no
// "type": "module") — `import.meta` isn't available; Playwright is always
// invoked from the repo root, so process.cwd() is the equivalent here.
const FIXTURE_PATH = path.join(process.cwd(), "e2e/fixtures/walking-skeleton-import.json");

/**
 * The literal restatement of the preplanner's Milestone-1 acceptance bullet
 * (v0 plan, Milestone 5): bootstrap first Admin -> login -> create
 * json_import connection -> sync job runs -> SyncRun recorded -> decrypted
 * transactions visible, owner-scoped. Runs against a fresh DB per test run
 * (playwright.config.ts's webServer wipes the sqlite file first).
 */
test("walking skeleton: bootstrap -> login -> json_import connection -> sync -> transactions", async ({
  page,
}) => {
  await page.goto("/");

  // Fresh instance: bootstrap form (not login form) renders first.
  await expect(page.getByRole("heading", { name: /manifold/i })).toBeVisible();
  await page.getByLabel("Name").fill("Admin User");
  await page.getByLabel("Email").fill("admin@example.com");
  await page.getByLabel("Password").fill("correct horse battery staple");
  await page.getByRole("button", { name: /create admin account/i }).click();

  // Bootstrap redirects into the authenticated shell (Overview).
  await expect(page.getByRole("link", { name: /connections/i })).toBeVisible();

  // Create a json_import connection with the fixture file.
  await page.getByRole("link", { name: /connections/i }).click();
  await expect(page.getByRole("heading", { name: "Connections", exact: true })).toBeVisible();
  await page.getByLabel("Display name").fill("E2E Wise Import");
  await page.locator("#file").setInputFiles(FIXTURE_PATH);
  await page.getByRole("button", { name: /^add connection$/i }).click();

  // Poll (via the UI's own polling, wired to GET /connections/{id}/sync-runs)
  // until the sync run reaches a terminal "ok" status.
  await expect(page.getByText(/^ok$/i)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("2 records")).toBeVisible();

  // Navigate to /transactions and assert the decrypted rows match the
  // fixture exactly (merchant, amount, currency — all round-tripped
  // through field-level encryption end to end).
  await page.getByRole("link", { name: /^transactions$/i }).click();
  await expect(page.getByRole("heading", { name: "Transactions", exact: true })).toBeVisible();

  await expect(page.getByText("Tesco Stores 3847")).toBeVisible();
  await expect(page.getByText("Acme Employer Ltd")).toBeVisible();
  await expect(page.getByText("−£54.21")).toBeVisible();
  await expect(page.getByText("+£3,200.00")).toBeVisible();

  // Theme switcher works and persists across reload (Milestone 5 acceptance).
  await page.getByRole("button", { name: "Dark" }).click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page.reload();
  await expect(page.locator("html")).toHaveClass(/dark/);
});

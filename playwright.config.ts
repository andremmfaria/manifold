import { defineConfig } from "@playwright/test";
import path from "node:path";

// Root package.json has no "type": "module", so this file is loaded as CJS
// by Playwright's config loader — `import.meta` isn't available there.
// `process.cwd()` is equivalent in practice since Playwright is always run
// from the repo root (where this config lives).
const repoRoot = process.cwd();
const testDbPath = path.join(repoRoot, "backend/.data/e2e-walking-skeleton.db");
const ageKeyfilePath = path.join(repoRoot, "secrets/manifold.age");

export default defineConfig({
  testDir: "./e2e",
  timeout: 30_000,
  fullyParallel: false,
  workers: 1,
  use: {
    baseURL: "http://localhost:4173",
    trace: "retain-on-failure",
  },
  webServer: [
    {
      command: `rm -f "${testDbPath}"* && npm run -w backend build && npm run -w backend start`,
      cwd: repoRoot,
      port: 3000,
      reuseExistingServer: false,
      env: {
        // Fresh DB per Playwright run (system-design.md M5 acceptance:
        // "fresh DB -> bootstrap admin -> ..."). better-sqlite3 creates the
        // file if absent; removed before each run via the `rm` prefix below.
        DATABASE_URL: `file:${testDbPath}`,
        REDIS_URL: "redis://localhost:6379",
        AGE_KEYFILE_PATH: ageKeyfilePath,
        PORT: "3000",
      },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 60_000,
    },
    {
      command: "npm run -w frontend build && npm run -w frontend preview",
      cwd: repoRoot,
      port: 4173,
      reuseExistingServer: false,
      stdout: "pipe",
      stderr: "pipe",
      timeout: 60_000,
    },
  ],
});

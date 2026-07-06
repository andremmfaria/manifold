import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "sqlite",
  schema: "./drizzle/schema.sqlite.ts",
  out: "./drizzle/migrations/sqlite",
  dbCredentials: {
    url: process.env.SQLITE_URL ?? "file:./.data/verify-dialects-sqlite.db",
  },
});

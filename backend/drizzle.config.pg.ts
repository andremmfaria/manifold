import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "./drizzle/schema.pg.ts",
  out: "./drizzle/migrations/postgres",
  dbCredentials: {
    url: process.env.POSTGRES_URL ?? "postgres://manifold:manifold@localhost:55432/manifold_verify",
  },
});

import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "mysql",
  schema: "./drizzle/schema.mysql.ts",
  out: "./drizzle/migrations/mysql",
  dbCredentials: {
    url: process.env.MYSQL_URL ?? "mysql://manifold:manifold@localhost:53306/manifold_verify",
  },
});

#!/usr/bin/env node
/**
 * Cross-dialect schema verification gate (v0 plan, Milestone 1, task 7).
 *
 * For each of sqlite/postgres/mariadb: apply the generated migrations to a
 * throwaway target, then round-trip a fixture row through every one of the
 * 10 v0 tables and assert exact per-column equality (not just "insert +
 * select didn't throw") — per the reviewer's advisory, SQLite's dynamic
 * typing can silently accept what MySQL/MariaDB would coerce or truncate.
 *
 * Postgres/MariaDB run in ephemeral Docker containers
 * (docker-compose.test.yml), brought up and torn down entirely within this
 * script's lifetime.
 */
import { execFileSync } from "node:child_process";
import path from "node:path";
import { verifySqlite } from "./verify-dialects/verify-sqlite.js";
import { verifyPostgres } from "./verify-dialects/verify-postgres.js";
import { verifyMysql } from "./verify-dialects/verify-mysql.js";

const repoRoot = path.resolve(import.meta.dirname, "../..");
const composeFile = path.join(repoRoot, "docker-compose.test.yml");

function compose(...args: string[]): string {
  return execFileSync("docker", ["compose", "-f", composeFile, ...args], {
    encoding: "utf8",
  });
}

async function waitHealthy(service: string, timeoutMs = 90_000): Promise<void> {
  const start = Date.now();
  for (;;) {
    const out = compose("ps", "--format", "json", service).trim();
    if (out) {
      const lines = out
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as { Health?: string });
      if (lines.some((l) => l.Health === "healthy")) return;
    }
    if (Date.now() - start > timeoutMs) {
      throw new Error(`${service} did not become healthy within ${timeoutMs}ms`);
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
}

async function main(): Promise<void> {
  const only = process.argv[2]; // optional: "sqlite" | "postgres" | "mysql"

  if (!only || only === "sqlite") {
    await verifySqlite();
  }

  if (only === "sqlite") return;

  console.log("Starting ephemeral postgres-test/mariadb-test containers...");
  compose("up", "-d", "postgres-test", "mariadb-test");
  try {
    await Promise.all([waitHealthy("postgres-test"), waitHealthy("mariadb-test")]);

    if (!only || only === "postgres") await verifyPostgres();
    if (!only || only === "mysql") await verifyMysql();
  } finally {
    console.log("Tearing down ephemeral test containers...");
    compose("down", "-v");
  }
}

main()
  .then(() => {
    console.log("db:verify-dialects — ALL DIALECTS PASSED.");
    process.exit(0);
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });

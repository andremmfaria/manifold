/**
 * Node port of `manifold.cli::check_config`. Pure function over an env-like record (not
 * `process.env` directly) so it's trivially unit-testable -- the `cli/index.ts` program wrapper
 * reads `process.env` and prints/exits based on this function's result.
 */
export interface CheckConfigResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  info: string[];
}

export function checkConfig(env: Record<string, string | undefined>): CheckConfigResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  const secretKey = env.SECRET_KEY ?? "dev-secret-key";
  if (!secretKey) {
    errors.push("SECRET_KEY is not set");
  }
  if (!env.ADMIN_USERNAME) {
    warnings.push("ADMIN_USERNAME not set -- required on first run (empty users table)");
  }
  if (!env.ADMIN_PASSWORD) {
    warnings.push("ADMIN_PASSWORD not set -- required on first run (empty users table)");
  }

  const databaseUrl = env.DATABASE_URL ?? "sqlite+aiosqlite:///data/manifold.db";
  const redisUrl = env.REDIS_URL ?? "redis://manifold-redis:6379/0";

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    info: [`database_url    = ${databaseUrl}`, `redis_url       = ${redisUrl}`],
  };
}

import { getD1 } from "./d1.ts";
import { withPgClient, type DbClient } from "./client.ts";
import { getRuntimeEnv } from "../lib/runtime-env.ts";

/**
 * Resolves a PostgreSQL connection string for domains migrated to `DbClient` only when
 * explicitly requested (`options.connectionString`) or opted into via `URMED_USE_POSTGRES=1`
 * + `DATABASE_URL` / `URMED_PG_DATABASE_URL`, keeping existing Cloudflare D1 behavior intact
 * by default until full Worker/Hyperdrive cutover.
 */
export function resolveDomainPgConnectionString(explicitConnectionString?: string): string | null {
  if (explicitConnectionString?.trim()) {
    return explicitConnectionString.trim();
  }
  const env = typeof process !== "undefined" ? process.env : undefined;
  const worker = getRuntimeEnv();
  const flag = (worker.URMED_USE_POSTGRES ?? env?.URMED_USE_POSTGRES)?.trim().toLowerCase();
  if (flag === "1" || flag === "true") {
    const url = worker.URMED_USE_POSTGRES !== undefined
      ? (worker.URMED_PG_DATABASE_URL?.trim() || worker.DATABASE_URL?.trim())
      : (env?.URMED_PG_DATABASE_URL?.trim() || env?.DATABASE_URL?.trim());
    if (!url) {
      throw new Error("URMED_USE_POSTGRES is enabled without DATABASE_URL or URMED_PG_DATABASE_URL");
    }
    return url;
  }
  return null;
}

/**
 * Runs a domain operation with a request-scoped PostgreSQL `DbClient` (closing its
 * socket in `finally`) when PostgreSQL is active, or falls back to `getD1()`.
 */
export async function withDomainDb<T>(
  fn: (db: D1Database | DbClient) => Promise<T>,
  options?: { connectionString?: string },
): Promise<T> {
  const pgUrl = resolveDomainPgConnectionString(options?.connectionString);
  if (pgUrl) {
    return withPgClient(pgUrl, (client) => fn(client));
  }
  return fn(getD1());
}

import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import type pg from "pg";
import {
  createPgPool,
  createPgPoolDbClient,
  type DbClient,
} from "./client.ts";
import * as schema from "./schema.ts";

export { createPgTypeOverrides } from "./pg-types.ts";
export * from "./pg-types.ts";
export * from "./pg-errors.ts";
export * from "./client.ts";
export * from "./d1-compat.ts";
export * from "./runtime.ts";

export type Database = NodePgDatabase<typeof schema>;

export function createDrizzleDb(clientOrPool: pg.Pool | pg.PoolClient | pg.Client): Database {
  return drizzle(clientOrPool, { schema });
}

export function getDb(connectionString?: string): Database & { $client: pg.Pool } {
  const url = connectionString ?? process.env.DATABASE_URL;
  if (!url) {
    throw new Error(
      "PostgreSQL connection string is unavailable. Pass connectionString or set DATABASE_URL.",
    );
  }
  const pool = createPgPool(url);
  return drizzle(pool, { schema }) as Database & { $client: pg.Pool };
}

/**
 * Creates a pooled PostgreSQL `DbClient` using `connectionString` or `DATABASE_URL`
 * (`PG-OD-02`, `PG-OD-04`). Do NOT share request-scoped connections across concurrent
 * Cloudflare Worker requests; in Workers use `createPgClientDbClient` / `withPgClient`.
 */
export function getPgClient(connectionString?: string, max = 10): DbClient {
  const url = connectionString ?? process.env.DATABASE_URL;
  if (!url) {
    throw new Error(
      "PostgreSQL connection string is unavailable. Pass connectionString or set DATABASE_URL.",
    );
  }
  return createPgPoolDbClient(createPgPool(url, max), { ownsPool: true });
}

export { schema };

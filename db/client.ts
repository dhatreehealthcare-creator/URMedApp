import pg from "pg";
import {
  DbTransactionClosedError,
  isPgRetryableConflict,
} from "./pg-errors.ts";
import {
  createPgTypeOverrides,
  normalizePgParams,
} from "./pg-types.ts";

const { Client, Pool } = pg;

export type DbEngine = "postgres" | "d1";

export type DbIsolationLevel = "read_committed" | "repeatable_read" | "serializable";

export interface DbQueryResult<TRow extends Record<string, unknown> = Record<string, unknown>> {
  rows: TRow[];
  rowCount: number;
  command: string;
}

export interface DbExecuteResult {
  rowCount: number;
  command: string;
}

export interface DbQueryable {
  readonly engine: DbEngine;
  query<TRow extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<DbQueryResult<TRow>>;
  queryOne<TRow extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<TRow | null>;
  execute(sql: string, params?: readonly unknown[]): Promise<DbExecuteResult>;
}

export interface DbTransaction extends DbQueryable {
  readonly isTransaction: true;
  setLocalStatementTimeout(timeoutMs: number): Promise<void>;
  setLocalLockTimeout(timeoutMs: number): Promise<void>;
  /**
   * Acquires the collision-free transaction-scoped audit hash-chain advisory lock
   * matching `fn_acquire_audit_chain_lock(p_vendor_id)` (`PG-OD-09` Conditions 6 & 8):
   * - `vendorId === null`: 2-arg namespace `pg_advisory_xact_lock(1096107588, 0)`
   * - `vendorId !== null`: 1-arg namespace `pg_advisory_xact_lock(vendorId)`
   */
  acquireAuditChainLock(vendorId: number | null): Promise<void>;
}

export interface DbTransactionRetryPolicy {
  /**
   * Mandatory safety marker (`PG-OD-09` Condition 11): callers must assert that the
   * callback performs ONLY idempotent database operations and NO external I/O.
   */
  readonly idempotentDbOnly: true;
  readonly maxAttempts: number;
  readonly baseDelayMs?: number;
  readonly maxDelayMs?: number;
}

export interface DbTransactionOptions {
  isolationLevel?: DbIsolationLevel;
  readOnly?: boolean;
  statementTimeoutMs?: number;
  lockTimeoutMs?: number;
  retryOnConflict?: DbTransactionRetryPolicy;
}

export interface DbClient extends DbQueryable {
  readonly isTransaction: false;
  transaction<T>(
    fn: (tx: DbTransaction) => Promise<T>,
    options?: DbTransactionOptions,
  ): Promise<T>;
  close(): Promise<void>;
}

type PgRawExecutor = {
  query<TRow extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    values?: unknown[],
  ): Promise<pg.QueryResult<TRow>>;
};

const PLATFORM_AUDIT_LOCK_NAMESPACE = 1096107588; // 'AUDT'
const PLATFORM_AUDIT_LOCK_KEY = 0;

function normalizeNonNegativeIntMs(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${label} must be a non-negative safe integer (received ${String(value)})`);
  }
  return value;
}

function buildBeginSql(options?: DbTransactionOptions): string {
  const parts = ["BEGIN"];
  if (options?.isolationLevel === "read_committed") {
    parts.push("ISOLATION LEVEL READ COMMITTED");
  } else if (options?.isolationLevel === "repeatable_read") {
    parts.push("ISOLATION LEVEL REPEATABLE READ");
  } else if (options?.isolationLevel === "serializable") {
    parts.push("ISOLATION LEVEL SERIALIZABLE");
  } else if (options?.isolationLevel !== undefined) {
    throw new TypeError(`Unsupported isolationLevel: ${String(options.isolationLevel)}`);
  }

  if (options?.readOnly === true) {
    parts.push("READ ONLY");
  }
  return parts.join(" ");
}

async function runPgQuery<TRow extends Record<string, unknown> = Record<string, unknown>>(
  executor: PgRawExecutor,
  sql: string,
  params?: readonly unknown[],
): Promise<DbQueryResult<TRow>> {
  if (typeof sql !== "string" || sql.trim().length === 0) {
    throw new TypeError("SQL query string must be non-empty");
  }
  const normalized = params && params.length > 0 ? normalizePgParams(params) : [];
  const res =
    normalized.length > 0
      ? await executor.query<TRow>(sql, normalized)
      : await executor.query<TRow>(sql);
  return {
    rows: res.rows,
    rowCount: res.rowCount ?? 0,
    command: res.command ?? "",
  };
}

function createSerialExecutor() {
  let tail: Promise<unknown> = Promise.resolve();
  return function serialize<T>(op: () => Promise<T>): Promise<T> {
    const next = tail.then(op, op);
    tail = next.then(() => undefined, () => undefined);
    return next;
  };
}

function createPgTransactionHandle(
  client: pg.ClientBase,
  isClosed: () => boolean,
): DbTransaction {
  const serialize = createSerialExecutor();
  const assertOpen = () => {
    if (isClosed()) {
      throw new DbTransactionClosedError();
    }
  };

  return {
    engine: "postgres",
    isTransaction: true,

    async query<TRow extends Record<string, unknown> = Record<string, unknown>>(
      sql: string,
      params?: readonly unknown[],
    ): Promise<DbQueryResult<TRow>> {
      assertOpen();
      return serialize(() => {
        assertOpen();
        return runPgQuery<TRow>(client, sql, params);
      });
    },

    async queryOne<TRow extends Record<string, unknown> = Record<string, unknown>>(
      sql: string,
      params?: readonly unknown[],
    ): Promise<TRow | null> {
      const res = await this.query<TRow>(sql, params);
      return res.rows[0] ?? null;
    },

    async execute(sql: string, params?: readonly unknown[]): Promise<DbExecuteResult> {
      const res = await this.query(sql, params);
      return {
        rowCount: res.rowCount,
        command: res.command,
      };
    },

    async setLocalStatementTimeout(timeoutMs: number): Promise<void> {
      assertOpen();
      const ms = normalizeNonNegativeIntMs(timeoutMs, "statementTimeoutMs");
      await serialize(async () => {
        assertOpen();
        await client.query(`SET LOCAL statement_timeout = '${ms}ms'`);
      });
    },

    async setLocalLockTimeout(timeoutMs: number): Promise<void> {
      assertOpen();
      const ms = normalizeNonNegativeIntMs(timeoutMs, "lockTimeoutMs");
      await serialize(async () => {
        assertOpen();
        await client.query(`SET LOCAL lock_timeout = '${ms}ms'`);
      });
    },

    async acquireAuditChainLock(vendorId: number | null): Promise<void> {
      assertOpen();
      if (vendorId === null) {
        await serialize(async () => {
          assertOpen();
          await client.query(
            "SELECT pg_advisory_xact_lock($1::integer, $2::integer)",
            [PLATFORM_AUDIT_LOCK_NAMESPACE, PLATFORM_AUDIT_LOCK_KEY],
          );
        });
        return;
      }
      if (!Number.isSafeInteger(vendorId)) {
        throw new RangeError(`vendorId must be null or a safe integer (received ${String(vendorId)})`);
      }
      await serialize(async () => {
        assertOpen();
        await client.query("SELECT pg_advisory_xact_lock($1::bigint)", [vendorId]);
      });
    },
  };
}

function computeRetryDelayMs(attempt: number, policy: DbTransactionRetryPolicy): number {
  const base = normalizeNonNegativeIntMs(policy.baseDelayMs ?? 15, "baseDelayMs");
  const max = normalizeNonNegativeIntMs(policy.maxDelayMs ?? 200, "maxDelayMs");
  const exponential = Math.min(max, base * 2 ** (attempt - 1));
  const jitter = Math.floor(Math.random() * Math.max(1, Math.floor(exponential / 2)));
  return Math.min(max, exponential + jitter);
}

function sleepMs(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function executeTransactionAttempt<T>(
  client: pg.ClientBase,
  fn: (tx: DbTransaction) => Promise<T>,
  options: DbTransactionOptions | undefined,
  onFinally?: (rollbackFailure: Error | null) => void,
): Promise<T> {
  let txClosed = false;
  let txActive = false;
  let txCommitted = false;
  let rollbackFailure: Error | null = null;

  const tx = createPgTransactionHandle(client, () => txClosed);

  try {
    await client.query(buildBeginSql(options));
    txActive = true;

    if (options?.statementTimeoutMs !== undefined) {
      await tx.setLocalStatementTimeout(options.statementTimeoutMs);
    }
    if (options?.lockTimeoutMs !== undefined) {
      await tx.setLocalLockTimeout(options.lockTimeoutMs);
    }

    const result = await fn(tx);
    txClosed = true;
    await client.query("COMMIT");
    txCommitted = true;
    txActive = false;
    return result;
  } catch (error) {
    txClosed = true;
    if (txActive && !txCommitted) {
      try {
        await client.query("ROLLBACK");
      } catch (rbErr) {
        rollbackFailure = rbErr instanceof Error ? rbErr : new Error(String(rbErr));
      }
    }
    throw error;
  } finally {
    txClosed = true;
    if (onFinally) {
      onFinally(rollbackFailure);
    }
  }
}

async function executeWithRetryPolicy<T>(
  retryPolicy: DbTransactionRetryPolicy | undefined,
  attemptFn: () => Promise<T>,
): Promise<T> {
  if (!retryPolicy) {
    return attemptFn();
  }
  if (retryPolicy.idempotentDbOnly !== true) {
    throw new TypeError(
      "retryOnConflict requires idempotentDbOnly: true; external I/O transactions cannot be retried (PG-OD-09)",
    );
  }
  const maxAttempts = retryPolicy.maxAttempts;
  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 10) {
    throw new RangeError("retryOnConflict.maxAttempts must be an integer between 1 and 10");
  }

  for (let attempt = 1; ; attempt += 1) {
    try {
      return await attemptFn();
    } catch (error) {
      if (attempt >= maxAttempts || !isPgRetryableConflict(error)) {
        throw error;
      }
      await sleepMs(computeRetryDelayMs(attempt, retryPolicy));
    }
  }
}

export function createPgPool(
  connectionStringOrConfig: string | pg.PoolConfig,
  max = 10,
): pg.Pool {
  const baseConfig: pg.PoolConfig =
    typeof connectionStringOrConfig === "string"
      ? { connectionString: connectionStringOrConfig, max }
      : { max, ...connectionStringOrConfig };
  return new Pool({
    ...baseConfig,
    types: baseConfig.types ?? (createPgTypeOverrides() as unknown as pg.CustomTypesConfig),
  });
}

export function createPgClient(
  connectionStringOrConfig: string | pg.ClientConfig,
): pg.Client {
  const baseConfig: pg.ClientConfig =
    typeof connectionStringOrConfig === "string"
      ? { connectionString: connectionStringOrConfig }
      : { ...connectionStringOrConfig };
  return new Client({
    ...baseConfig,
    types: baseConfig.types ?? (createPgTypeOverrides() as unknown as pg.CustomTypesConfig),
  });
}

/**
 * Wraps a `pg.Pool` (for Node.js services, integration suites, and CLI jobs) as a
 * typed `DbClient` with isolated type overrides, explicit `BEGIN`/`COMMIT`/`ROLLBACK`
 * lifecycle, guaranteed `PoolClient.release()`, and optional bounded conflict retries
 * strictly for idempotent database-only transactions.
 */
export function createPgPoolDbClient(
  poolOrConfig: pg.Pool | string | pg.PoolConfig,
  options?: { ownsPool?: boolean },
): DbClient {
  const pool =
    poolOrConfig instanceof Pool
      ? poolOrConfig
      : createPgPool(poolOrConfig);
  const ownsPool = options?.ownsPool ?? !(poolOrConfig instanceof Pool);
  let closed = false;

  const assertOpen = () => {
    if (closed) {
      throw new Error("PostgreSQL DbClient pool has already been closed");
    }
  };

  return {
    engine: "postgres",
    isTransaction: false,

    async query<TRow extends Record<string, unknown> = Record<string, unknown>>(
      sql: string,
      params?: readonly unknown[],
    ): Promise<DbQueryResult<TRow>> {
      assertOpen();
      return runPgQuery<TRow>(pool, sql, params);
    },

    async queryOne<TRow extends Record<string, unknown> = Record<string, unknown>>(
      sql: string,
      params?: readonly unknown[],
    ): Promise<TRow | null> {
      assertOpen();
      const res = await runPgQuery<TRow>(pool, sql, params);
      return res.rows[0] ?? null;
    },

    async execute(sql: string, params?: readonly unknown[]): Promise<DbExecuteResult> {
      assertOpen();
      const res = await runPgQuery(pool, sql, params);
      return {
        rowCount: res.rowCount,
        command: res.command,
      };
    },

    async transaction<T>(
      fn: (tx: DbTransaction) => Promise<T>,
      txOptions?: DbTransactionOptions,
    ): Promise<T> {
      assertOpen();
      return executeWithRetryPolicy(txOptions?.retryOnConflict, async () => {
        const client = await pool.connect();
        return executeTransactionAttempt(client, fn, txOptions, (rollbackFailure) => {
          client.release(rollbackFailure ?? false);
        });
      });
    },

    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      if (ownsPool && !pool.ended && !pool.ending) {
        await pool.end();
      }
    },
  };
}

/**
 * Wraps a request-scoped `pg.Client` (suitable for Cloudflare Workers + Hyperdrive via
 * `pg-cloudflare`, where each request creates and closes its own socket cleanly without
 * sharing isolate-global clients or pools across requests).
 */
export function createPgClientDbClient(
  clientOrConfig: pg.Client | string | pg.ClientConfig,
  options?: { ownsClient?: boolean; alreadyConnected?: boolean },
): DbClient {
  const client =
    clientOrConfig instanceof Client
      ? clientOrConfig
      : createPgClient(clientOrConfig);
  const ownsClient = options?.ownsClient ?? !(clientOrConfig instanceof Client);
  let closed = false;
  let connected = options?.alreadyConnected ?? false;
  let connectPromise: Promise<void> | null = null;
  let activeTransaction = false;
  const serialize = createSerialExecutor();

  const assertOpen = () => {
    if (closed) {
      throw new Error("PostgreSQL request DbClient has already been closed");
    }
  };

  const ensureConnected = async () => {
    assertOpen();
    if (connected) return;
    if (!connectPromise) {
      connectPromise = client
        .connect()
        .then(() => {
          connected = true;
        })
        .catch((err) => {
          connectPromise = null;
          throw err;
        });
    }
    await connectPromise;
  };

  return {
    engine: "postgres",
    isTransaction: false,

    async query<TRow extends Record<string, unknown> = Record<string, unknown>>(
      sql: string,
      params?: readonly unknown[],
    ): Promise<DbQueryResult<TRow>> {
      await ensureConnected();
      if (activeTransaction) {
        throw new Error(
          "Cannot execute non-transactional query on a single-connection DbClient while a transaction is active; pass tx explicitly.",
        );
      }
      return serialize(() => runPgQuery<TRow>(client, sql, params));
    },

    async queryOne<TRow extends Record<string, unknown> = Record<string, unknown>>(
      sql: string,
      params?: readonly unknown[],
    ): Promise<TRow | null> {
      const res = await this.query<TRow>(sql, params);
      return res.rows[0] ?? null;
    },

    async execute(sql: string, params?: readonly unknown[]): Promise<DbExecuteResult> {
      const res = await this.query(sql, params);
      return {
        rowCount: res.rowCount,
        command: res.command,
      };
    },

    async transaction<T>(
      fn: (tx: DbTransaction) => Promise<T>,
      txOptions?: DbTransactionOptions,
    ): Promise<T> {
      await ensureConnected();
      if (activeTransaction) {
        throw new Error(
          "Cannot start nested or concurrent transactions on a single-connection DbClient; pass the active DbTransaction explicitly.",
        );
      }
      return executeWithRetryPolicy(txOptions?.retryOnConflict, async () => {
        activeTransaction = true;
        try {
          return await executeTransactionAttempt(client, fn, txOptions);
        } finally {
          activeTransaction = false;
        }
      });
    },

    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      if (ownsClient && (connected || connectPromise)) {
        try {
          await client.end();
        } catch {
          // Socket may already be closed/errored; suppress cleanup double-faults.
        }
      }
    },
  };
}

/**
 * Opens a request-scoped `pg.Client`-backed `DbClient`, executes `fn`, and guarantees
 * socket cleanup via `close()` in `finally` (`PG-OD-02`, `PG-OD-04` Condition 4).
 */
export async function withPgClient<T>(
  clientOrConfig: pg.Client | string | pg.ClientConfig,
  fn: (db: DbClient) => Promise<T>,
): Promise<T> {
  const db = createPgClientDbClient(clientOrConfig);
  try {
    return await fn(db);
  } finally {
    await db.close();
  }
}

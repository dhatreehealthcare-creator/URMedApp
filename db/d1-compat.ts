import type { DbClient, DbTransaction } from "./client.ts";
import {
  UnsupportedD1SqlCompatibilityError,
  UnsupportedD1TransactionError,
} from "./pg-errors.ts";

export interface ConvertedSqlPlaceholders {
  sql: string;
  paramCount: number;
  style: "question_mark" | "dollar" | "none";
}

function scanSqlOutsideLiterals(
  sql: string,
  onUnquotedChunk: (chunk: string) => string,
): string {
  let out = "";
  let buffer = "";
  let i = 0;

  const flush = () => {
    if (buffer.length > 0) {
      out += onUnquotedChunk(buffer);
      buffer = "";
    }
  };

  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];

    // Line comment: -- ...\n
    if (ch === "-" && next === "-") {
      flush();
      const start = i;
      i += 2;
      while (i < sql.length && sql[i] !== "\n") i += 1;
      out += sql.slice(start, i);
      continue;
    }

    // Block comment (supports PostgreSQL nested /* ... /* ... */ ... */)
    if (ch === "/" && next === "*") {
      flush();
      const start = i;
      i += 2;
      let depth = 1;
      while (i < sql.length && depth > 0) {
        if (sql[i] === "/" && sql[i + 1] === "*") {
          depth += 1;
          i += 2;
        } else if (sql[i] === "*" && sql[i + 1] === "/") {
          depth -= 1;
          i += 2;
        } else {
          i += 1;
        }
      }
      out += sql.slice(start, i);
      continue;
    }

    // Single-quoted string literal (including E'...' escapes or doubled '')
    if (ch === "'" || ((ch === "E" || ch === "e") && next === "'")) {
      flush();
      const isEscapedLiteral = ch !== "'";
      const start = i;
      i += isEscapedLiteral ? 2 : 1;
      while (i < sql.length) {
        if (isEscapedLiteral && sql[i] === "\\") {
          i += 2;
          continue;
        }
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      out += sql.slice(start, i);
      continue;
    }

    // Double-quoted identifier
    if (ch === '"') {
      flush();
      const start = i;
      i += 1;
      while (i < sql.length) {
        if (sql[i] === '"') {
          if (sql[i + 1] === '"') {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      out += sql.slice(start, i);
      continue;
    }

    // Dollar-quoted string ($tag$...$tag$ or $$...$$)
    if (ch === "$") {
      const rest = sql.slice(i);
      const tagMatch = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(rest);
      if (tagMatch) {
        flush();
        const tag = tagMatch[0];
        const endIdx = sql.indexOf(tag, i + tag.length);
        if (endIdx === -1) {
          out += sql.slice(i);
          i = sql.length;
        } else {
          out += sql.slice(i, endIdx + tag.length);
          i = endIdx + tag.length;
        }
        continue;
      }
    }

    buffer += ch;
    i += 1;
  }

  flush();
  return out;
}

/**
 * Strips quoted string literals, quoted identifiers, dollar-quoted strings, and SQL
 * comments (replacing them with a single space) so static SQL dialect guards only inspect
 * actual SQL syntax tokens.
 */
function extractUnquotedSqlTokens(sql: string): string {
  const parts: string[] = [];
  let i = 0;

  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];

    if (ch === "-" && next === "-") {
      while (i < sql.length && sql[i] !== "\n") i += 1;
      parts.push(" ");
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      let depth = 1;
      while (i < sql.length && depth > 0) {
        if (sql[i] === "/" && sql[i + 1] === "*") {
          depth += 1;
          i += 2;
        } else if (sql[i] === "*" && sql[i + 1] === "/") {
          depth -= 1;
          i += 2;
        } else {
          i += 1;
        }
      }
      parts.push(" ");
      continue;
    }
    if (ch === "'" || ((ch === "E" || ch === "e") && next === "'")) {
      const isEscaped = ch !== "'";
      i += isEscaped ? 2 : 1;
      while (i < sql.length) {
        if (isEscaped && sql[i] === "\\") {
          i += 2;
          continue;
        }
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      parts.push(" ");
      continue;
    }
    if (ch === '"') {
      i += 1;
      while (i < sql.length) {
        if (sql[i] === '"') {
          if (sql[i + 1] === '"') {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      parts.push(" ");
      continue;
    }
    if (ch === "$") {
      const tagMatch = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i));
      if (tagMatch) {
        const tag = tagMatch[0];
        const endIdx = sql.indexOf(tag, i + tag.length);
        i = endIdx === -1 ? sql.length : endIdx + tag.length;
        parts.push(" ");
        continue;
      }
    }

    parts.push(ch);
    i += 1;
  }

  return parts.join("");
}

/**
 * Converts SQLite/D1 `?` positional placeholders outside string literals, comments,
 * quoted identifiers, and dollar-quoted blocks into PostgreSQL `$1, $2, ...` parameters.
 */
export function convertQuestionMarksToPg(sql: string): ConvertedSqlPlaceholders {
  let questionCount = 0;
  let maxDollar = 0;
  let sawDollar = false;

  const converted = scanSqlOutsideLiterals(sql, (chunk) => {
    let chunkOut = "";
    for (let i = 0; i < chunk.length; i += 1) {
      const ch = chunk[i];
      if (ch === "?") {
        questionCount += 1;
        chunkOut += `$${questionCount}`;
        continue;
      }
      if (ch === "$") {
        const dollarMatch = /^\$(\d+)\b/.exec(chunk.slice(i));
        if (dollarMatch) {
          sawDollar = true;
          const idx = Number(dollarMatch[1]);
          if (idx > maxDollar) maxDollar = idx;
          chunkOut += dollarMatch[0];
          i += dollarMatch[0].length - 1;
          continue;
        }
      }
      chunkOut += ch;
    }
    return chunkOut;
  });

  if (questionCount > 0 && sawDollar) {
    throw new TypeError("Cannot mix ? and $n SQL placeholders in the same query");
  }
  if (questionCount > 0) {
    return { sql: converted, paramCount: questionCount, style: "question_mark" };
  }
  if (sawDollar) {
    return { sql: converted, paramCount: maxDollar, style: "dollar" };
  }
  return { sql: converted, paramCount: 0, style: "none" };
}

const NON_ABSTRACTABLE_PATTERNS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: "changes()", pattern: /\bchanges\s*\(\s*\)/i },
  { label: "last_insert_rowid()", pattern: /\blast_insert_rowid\s*\(\s*\)/i },
  { label: "sqlite_master", pattern: /\bsqlite_(?:master|schema)\b/i },
  { label: "PRAGMA", pattern: /\bpragma\b/i },
  {
    label: "INSERT OR IGNORE/REPLACE",
    pattern: /\binsert\s+or\s+(?:ignore|replace|abort|fail|rollback)\b/i,
  },
  {
    label: "SQLite date/aggregate function",
    pattern: /\b(?:julianday|strftime|group_concat|json_group_array|json_group_object)\s*\(/i,
  },
  { label: "GLOB", pattern: /\bglob\b/i },
  {
    label: "SQLite non-null IS/IS NOT comparison",
    pattern: /\bis\s+(?:not\s+)?(?:\?(?!\w)|\$\d+\b)/i,
  },
  {
    label: "Raw transaction control (BEGIN/COMMIT/ROLLBACK)",
    pattern: /\b(?:begin(?:\s+(?:immediate|deferred|exclusive))?|commit|rollback)\b/i,
  },
];

/**
 * Inspects unquoted SQL tokens for SQLite/D1-specific idioms that cannot be safely
 * translated mechanically at runtime (`PG-OD-04`, `PG-OD-06`, `PG-OD-07`).
 */
export function detectNonAbstractableD1Sql(sql: string): string[] {
  const tokens = extractUnquotedSqlTokens(sql);
  const hits: string[] = [];
  for (const rule of NON_ABSTRACTABLE_PATTERNS) {
    if (rule.pattern.test(tokens)) {
      hits.push(rule.label);
    }
  }
  return hits;
}

/**
 * Wraps an existing Cloudflare `D1Database` binding as a progressive `DbClient`.
 * Calling `.transaction()` throws `UnsupportedD1TransactionError` explicitly because D1
 * lacks interactive `BEGIN ... COMMIT` multi-step transactions (`PG-OD-04`).
 */
export function createD1DbClient(d1: D1Database): DbClient {
  let closed = false;

  const assertOpen = () => {
    if (closed) {
      throw new Error("D1 DbClient has already been closed");
    }
  };

  const prepareAndBind = (sql: string, params?: readonly unknown[]) => {
    const stmt = d1.prepare(sql);
    if (!params || params.length === 0) return stmt;
    for (let i = 0; i < params.length; i += 1) {
      if (params[i] === undefined) {
        throw new TypeError(
          `D1 parameter #${i + 1} cannot be undefined; pass null explicitly for SQL NULL`,
        );
      }
    }
    return stmt.bind(...params);
  };

  return {
    engine: "d1",
    isTransaction: false,

    async query<TRow extends Record<string, unknown> = Record<string, unknown>>(
      sql: string,
      params?: readonly unknown[],
    ) {
      assertOpen();
      const result = await prepareAndBind(sql, params).all<TRow>();
      const rows = result.results ?? [];
      return {
        rows,
        rowCount: Number(result.meta?.changes ?? rows.length),
        command: "",
      };
    },

    async queryOne<TRow extends Record<string, unknown> = Record<string, unknown>>(
      sql: string,
      params?: readonly unknown[],
    ): Promise<TRow | null> {
      assertOpen();
      const row = await prepareAndBind(sql, params).first<TRow>();
      return row ?? null;
    },

    async execute(sql: string, params?: readonly unknown[]) {
      assertOpen();
      const result = await prepareAndBind(sql, params).run();
      return {
        rowCount: Number(result.meta?.changes ?? 0),
        command: "",
      };
    },

    async transaction(): Promise<never> {
      assertOpen();
      throw new UnsupportedD1TransactionError();
    },

    async close(): Promise<void> {
      closed = true;
    },
  };
}

const PG_D1_STMT_BRAND = Symbol.for("urmed.pgD1CompatStmt");

interface PgD1CompatPreparedDescriptor {
  readonly [PG_D1_STMT_BRAND]: true;
  readonly owner: object;
  readonly pgSql: string;
  readonly paramCount: number;
  readonly params: readonly unknown[];
}

type CompatPrepared = D1PreparedStatement & {
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  __descriptor: PgD1CompatPreparedDescriptor;
};

/**
 * Exposes a `D1Database`-compatible surface (`.prepare()`, `.bind()`, `.first()`,
 * `.all()`, `.run()`, `.batch()`) backed by a PostgreSQL `DbClient` or active
 * `DbTransaction` for progressive migration.
 *
 * Explicit non-abstractable limits:
 * - Does NOT emulate `.meta.last_row_id` (always `undefined`; callers must use `INSERT ... RETURNING id`).
 * - Rejects SQLite-only idioms (`changes()`, `sqlite_master`, `INSERT OR IGNORE`, `julianday()`, etc.)
 *   by default (`strictSqlGuard: true`) instead of risking silent misbehavior.
 * - Executes `.batch([...])` sequentially inside a single `db.transaction(...)` when called on a
 *   `DbClient`, or sequentially within the existing active `DbTransaction`.
 */
export function createPgD1CompatDatabase(
  db: DbClient | DbTransaction,
  options?: { strictSqlGuard?: boolean },
): D1Database {
  if (db.engine !== "postgres") {
    throw new TypeError("createPgD1CompatDatabase requires a PostgreSQL DbClient or DbTransaction");
  }
  const strictSqlGuard = options?.strictSqlGuard ?? true;
  const ownerToken = {};

  const assertParamCountMatches = (descriptor: PgD1CompatPreparedDescriptor) => {
    if (descriptor.params.length !== descriptor.paramCount) {
      throw new RangeError(
        `SQL parameter count mismatch: expected ${descriptor.paramCount}, received ${descriptor.params.length}`,
      );
    }
  };

  const runDescriptor = async <T = Record<string, unknown>>(
    executor: DbClient | DbTransaction,
    descriptor: PgD1CompatPreparedDescriptor,
  ): Promise<D1Result<T>> => {
    assertParamCountMatches(descriptor);
    const result = await executor.query<Record<string, unknown>>(
      descriptor.pgSql,
      descriptor.params,
    );
    return {
      results: result.rows as unknown as T[],
      success: true,
      meta: {
        changes: result.rowCount,
        last_row_id: undefined,
      },
    };
  };

  const makeStatement = (
    pgSql: string,
    paramCount: number,
    params: readonly unknown[],
  ): CompatPrepared => {
    const descriptor: PgD1CompatPreparedDescriptor = {
      [PG_D1_STMT_BRAND]: true,
      owner: ownerToken,
      pgSql,
      paramCount,
      params,
    };

    return {
      __descriptor: descriptor,

      bind(...values: unknown[]): D1PreparedStatement {
        return makeStatement(pgSql, paramCount, [...values]);
      },

      async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
        const res = await runDescriptor<Record<string, unknown>>(db, descriptor);
        const row = res.results[0] ?? null;
        if (!row) return null;
        if (typeof colName === "string") {
          return (colName in row ? row[colName] : null) as T | null;
        }
        return row as T;
      },

      async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
        return runDescriptor<T>(db, descriptor);
      },

      async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
        return runDescriptor<T>(db, descriptor);
      },
    };
  };

  return {
    prepare(query: string): D1PreparedStatement {
      if (typeof query !== "string" || query.trim().length === 0) {
        throw new TypeError("Prepared SQL query must be a non-empty string");
      }
      if (strictSqlGuard) {
        const unsupported = detectNonAbstractableD1Sql(query);
        if (unsupported.length > 0) {
          throw new UnsupportedD1SqlCompatibilityError(unsupported, query);
        }
      }
      const { sql, paramCount } = convertQuestionMarksToPg(query);
      return makeStatement(sql, paramCount, []);
    },

    async batch<T = Record<string, unknown>>(
      statements: D1PreparedStatement[],
    ): Promise<D1Result<T>[]> {
      if (!Array.isArray(statements)) {
        throw new TypeError("batch() expects an array of prepared statements");
      }
      if (statements.length === 0) return [];

      const descriptors = statements.map((stmt, idx) => {
        const candidate = stmt as Partial<CompatPrepared> | null | undefined;
        const descriptor = candidate?.__descriptor;
        if (
          !descriptor
          || descriptor[PG_D1_STMT_BRAND] !== true
          || descriptor.owner !== ownerToken
        ) {
          throw new TypeError(
            `batch() statement at index ${idx} was not created by this PostgreSQL compatibility database`,
          );
        }
        assertParamCountMatches(descriptor);
        return descriptor;
      });

      const runAll = async (executor: DbClient | DbTransaction): Promise<D1Result<T>[]> => {
        const results: D1Result<T>[] = [];
        for (const descriptor of descriptors) {
          results.push(await runDescriptor<T>(executor, descriptor));
        }
        return results;
      };

      if (db.isTransaction) {
        return runAll(db);
      }
      return db.transaction((tx) => runAll(tx));
    },
  };
}

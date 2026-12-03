export type PgErrorCategory =
  | "unique_violation"
  | "foreign_key_violation"
  | "check_violation"
  | "exclusion_violation"
  | "not_null_violation"
  | "invalid_text_representation"
  | "undefined_table"
  | "serialization_failure"
  | "deadlock_detected"
  | "domain_trigger_error"
  | "timeout_or_cancelled"
  | "connection_error"
  | "unknown";

export interface PgDatabaseErrorLike {
  code?: unknown;
  constraint?: unknown;
  table?: unknown;
  column?: unknown;
  detail?: unknown;
  hint?: unknown;
  schema?: unknown;
  message?: unknown;
}

export interface PgErrorInfo {
  code: string | null;
  constraint: string | null;
  table: string | null;
  column: string | null;
  detail: string | null;
  message: string;
  category: PgErrorCategory;
  isRetryableConflict: boolean;
}

function asOptionalString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function classifySqlState(code: string | null, message: string): PgErrorCategory {
  switch (code) {
    case "23505":
      return "unique_violation";
    case "23503":
      return "foreign_key_violation";
    case "23514":
      return "check_violation";
    case "23P01":
      return "exclusion_violation";
    case "23502":
      return "not_null_violation";
    case "22P02":
      return "invalid_text_representation";
    case "42P01":
      return "undefined_table";
    case "40001":
      return "serialization_failure";
    case "40P01":
      return "deadlock_detected";
    case "P0001":
      return "domain_trigger_error";
    case "57014":
      return "timeout_or_cancelled";
    default:
      break;
  }
  if (code && code.startsWith("08")) {
    return "connection_error";
  }
  if (/ECONNREFUSED|ECONNRESET|ETIMEDOUT|Connection terminated|Client has already been closed/i.test(message)) {
    return "connection_error";
  }
  return "unknown";
}

/**
 * Extracts normalized PostgreSQL error metadata (SQLSTATE, constraint, table, column,
 * detail, and retryability) from `pg` / `pg-protocol` errors or wrapped causes.
 */
export function extractPgErrorInfo(error: unknown): PgErrorInfo {
  const errObj =
    error && typeof error === "object" ? (error as PgDatabaseErrorLike & { cause?: unknown }) : {};
  const causeObj =
    !errObj.code && errObj.cause && typeof errObj.cause === "object"
      ? (errObj.cause as PgDatabaseErrorLike)
      : errObj;

  const code = asOptionalString(causeObj.code);
  const message =
    error instanceof Error
      ? error.message
      : typeof causeObj.message === "string"
        ? causeObj.message
        : String(error ?? "");
  const category = classifySqlState(code, message);

  return {
    code,
    constraint: asOptionalString(causeObj.constraint),
    table: asOptionalString(causeObj.table),
    column: asOptionalString(causeObj.column),
    detail: asOptionalString(causeObj.detail),
    message,
    category,
    isRetryableConflict: code === "40P01" || code === "40001",
  };
}

export function isPgUniqueViolation(error: unknown): boolean {
  return extractPgErrorInfo(error).code === "23505";
}

export function isPgForeignKeyViolation(error: unknown): boolean {
  return extractPgErrorInfo(error).code === "23503";
}

export function isPgCheckViolation(error: unknown): boolean {
  return extractPgErrorInfo(error).code === "23514";
}

export function isPgExclusionViolation(error: unknown): boolean {
  return extractPgErrorInfo(error).code === "23P01";
}

export function isPgNotNullViolation(error: unknown): boolean {
  return extractPgErrorInfo(error).code === "23502";
}

export function isPgUndefinedTable(error: unknown): boolean {
  return extractPgErrorInfo(error).code === "42P01";
}

export function isPgRetryableConflict(error: unknown): boolean {
  return extractPgErrorInfo(error).isRetryableConflict;
}

export function isPgDomainTriggerError(error: unknown, tokenOrPattern?: string | RegExp): boolean {
  const info = extractPgErrorInfo(error);
  if (info.code !== "P0001") return false;
  if (tokenOrPattern === undefined) return true;
  if (typeof tokenOrPattern === "string") {
    return info.message.includes(tokenOrPattern);
  }
  return tokenOrPattern.test(info.message);
}

/**
 * Thrown when `transaction()` is called on a `D1Database`-backed client. Cloudflare D1 does
 * not support interactive multi-step `BEGIN ... COMMIT` transactions across `await` boundaries.
 */
export class UnsupportedD1TransactionError extends Error {
  readonly code = "UNSUPPORTED_D1_TRANSACTION";

  constructor(
    message = "D1 does not support interactive multi-step BEGIN/COMMIT transactions; use D1Database.batch() or a PostgreSQL DbClient.",
  ) {
    super(message);
    this.name = "UnsupportedD1TransactionError";
  }
}

/**
 * Thrown when the PostgreSQL D1-compatibility wrapper detects SQLite/D1 SQL constructs that
 * cannot be safely translated mechanically at runtime (`PG-OD-04`, `PG-OD-06`, `PG-OD-07`).
 */
export class UnsupportedD1SqlCompatibilityError extends Error {
  readonly code = "UNSUPPORTED_D1_SQL_COMPATIBILITY";
  readonly unsupportedConstructs: string[];

  constructor(constructs: string[], sqlPreview?: string) {
    const preview = sqlPreview ? ` SQL: ${sqlPreview.slice(0, 120)}` : "";
    super(
      `Non-abstractable SQLite/D1 SQL construct(s) detected (${constructs.join(", ")}); rewrite explicitly for PostgreSQL.${preview}`,
    );
    this.name = "UnsupportedD1SqlCompatibilityError";
    this.unsupportedConstructs = constructs;
  }
}

/**
 * Thrown when a caller attempts to use a `DbTransaction` handle after its `transaction()`
 * scope has already committed, rolled back, or closed.
 */
export class DbTransactionClosedError extends Error {
  readonly code = "DB_TRANSACTION_CLOSED";

  constructor(message = "DbTransaction is no longer active after commit or rollback") {
    super(message);
    this.name = "DbTransactionClosedError";
  }
}

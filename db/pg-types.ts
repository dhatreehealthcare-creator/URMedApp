import pg from "pg";

const { TypeOverrides } = pg;

export const PG_OID_BOOL = 16;
export const PG_OID_INT8 = 20;
export const PG_OID_INT2 = 21;
export const PG_OID_INT4 = 23;
export const PG_OID_JSON = 114;
export const PG_OID_INT8_ARRAY = 1016;
export const PG_OID_DATE = 1082;
export const PG_OID_TIMESTAMP = 1114;
export const PG_OID_DATE_ARRAY = 1182;
export const PG_OID_TIMESTAMPTZ = 1184;
export const PG_OID_TIMESTAMPTZ_ARRAY = 1185;
export const PG_OID_NUMERIC = 1700;
export const PG_OID_JSONB = 3802;

const PG_TIMESTAMPTZ_RE =
  /^(\d{4,})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(?:Z|([+-])(\d{2})(?::?(\d{2}))?(?::?(\d{2}))?)?$/;

const PG_DATE_RE = /^(\d{4,})-(\d{2})-(\d{2})$/;

const MIN_SAFE_BIGINT = BigInt(Number.MIN_SAFE_INTEGER);
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

/**
 * Parses a PostgreSQL `int8` (`BIGINT`) wire text value into a JavaScript `number`,
 * rejecting both positive and negative values outside `Number.isSafeInteger()` limits
 * (`PG-OD-05` Condition 2).
 */
export function parsePgSafeInt8(value: string): number {
  const trimmed = value.trim();
  if (!/^-?\d+$/.test(trimmed)) {
    throw new RangeError(`Invalid PostgreSQL int8 representation: ${value}`);
  }
  const asBigInt = BigInt(trimmed);
  if (asBigInt < MIN_SAFE_BIGINT || asBigInt > MAX_SAFE_BIGINT) {
    throw new RangeError(`PostgreSQL int8 value outside JavaScript safe-integer range: ${value}`);
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed)) {
    throw new RangeError(`PostgreSQL int8 value outside JavaScript safe-integer range: ${value}`);
  }
  return parsed;
}

/**
 * Preserves PostgreSQL `DATE` (OID 1082) as an exact `YYYY-MM-DD` string without
 * JavaScript `Date` construction or timezone shifts (`PG-OD-06` Condition 1).
 */
export function parsePgDateString(value: string): string {
  const trimmed = value.trim();
  if (!PG_DATE_RE.test(trimmed)) {
    throw new RangeError(`Unsupported or non-finite PostgreSQL DATE value: ${value}`);
  }
  return trimmed;
}

/**
 * Normalizes a PostgreSQL `TIMESTAMPTZ` (OID 1184) wire string into a canonical UTC
 * ISO-8601 string (`YYYY-MM-DDTHH:mm:ss(.ffffff)Z`) WITHOUT truncating sub-millisecond
 * microsecond fractional precision to JavaScript `Date` milliseconds (`PG-OD-06`).
 */
export function formatPgTimestamptzUtc(value: string): string {
  const trimmed = value.trim();
  if (trimmed === "infinity" || trimmed === "-infinity" || /\bBC$/i.test(trimmed)) {
    throw new RangeError(`Unsupported PostgreSQL TIMESTAMPTZ value: ${value}`);
  }
  const match = PG_TIMESTAMPTZ_RE.exec(trimmed);
  if (!match) {
    throw new RangeError(`Invalid PostgreSQL TIMESTAMPTZ representation: ${value}`);
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const fractional = match[7] ?? "";

  let offsetSeconds = 0;
  if (match[8]) {
    const sign = match[8] === "-" ? -1 : 1;
    const offHours = Number(match[9] ?? "0");
    const offMinutes = Number(match[10] ?? "0");
    const offSeconds = Number(match[11] ?? "0");
    offsetSeconds = sign * (offHours * 3600 + offMinutes * 60 + offSeconds);
  }

  const baseUtcMs = Date.UTC(year, month - 1, day, hour, minute, second);
  if (!Number.isFinite(baseUtcMs)) {
    throw new RangeError(`PostgreSQL TIMESTAMPTZ out of valid calendar range: ${value}`);
  }
  const adjustedUtc = new Date(baseUtcMs - offsetSeconds * 1000);
  const utcDatePart = [
    String(adjustedUtc.getUTCFullYear()).padStart(4, "0"),
    String(adjustedUtc.getUTCMonth() + 1).padStart(2, "0"),
    String(adjustedUtc.getUTCDate()).padStart(2, "0"),
  ].join("-");
  const utcTimePart = [
    String(adjustedUtc.getUTCHours()).padStart(2, "0"),
    String(adjustedUtc.getUTCMinutes()).padStart(2, "0"),
    String(adjustedUtc.getUTCSeconds()).padStart(2, "0"),
  ].join(":");

  // Preserve exact sub-millisecond digits (>= 3) while padding shorter/integer
  // timestamps to 3 millisecond digits so JS Date.toISOString() audit-hash strings round-trip cleanly.
  const normalizedFraction =
    fractional.length < 3 ? fractional.padEnd(3, "0") : fractional;
  return `${utcDatePart}T${utcTimePart}.${normalizedFraction}Z`;
}

/**
 * Parses a flat PostgreSQL text array literal (`{elem1,elem2,NULL,"quoted"}`) into
 * mapped JavaScript values or `null` entries.
 */
export function parsePgFlatArray<T>(
  raw: string,
  elementParser: (element: string) => T,
): Array<T | null> {
  const trimmed = raw.trim();
  if (trimmed === "{}") return [];
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) {
    throw new RangeError(`Invalid PostgreSQL array literal: ${raw}`);
  }

  const inner = trimmed.slice(1, -1);
  const result: Array<T | null> = [];
  let i = 0;

  while (i < inner.length) {
    if (inner[i] === '"') {
      i += 1;
      let token = "";
      while (i < inner.length) {
        const ch = inner[i];
        if (ch === "\\") {
          i += 1;
          if (i >= inner.length) {
            throw new RangeError(`Unterminated escape in PostgreSQL array literal: ${raw}`);
          }
          token += inner[i];
          i += 1;
          continue;
        }
        if (ch === '"') {
          i += 1;
          break;
        }
        token += ch;
        i += 1;
      }
      result.push(elementParser(token));
      if (i < inner.length) {
        if (inner[i] !== ",") {
          throw new RangeError(`Expected comma in PostgreSQL array literal: ${raw}`);
        }
        i += 1;
      }
    } else {
      let token = "";
      while (i < inner.length && inner[i] !== ",") {
        token += inner[i];
        i += 1;
      }
      result.push(token === "NULL" ? null : elementParser(token));
      if (i < inner.length && inner[i] === ",") {
        i += 1;
        if (i === inner.length) {
          result.push(null);
        }
      }
    }
  }

  return result;
}

/**
 * Isolated PostgreSQL type parser instance (`PG-OD-05` Condition 3, `PG-OD-06` Condition 1).
 * Avoids mutating `pg`'s global defaults while:
 * - parsing `int8` (`20`, `1016`) as safe JS `number`s with `RangeError` overflow checks,
 * - keeping `DATE` (`1082`, `1182`) as exact `YYYY-MM-DD` strings,
 * - preserving `TIMESTAMPTZ` (`1184`, `1185`) as canonical UTC ISO strings without losing microseconds,
 * - leaving `NUMERIC` (`1700`) unparsed as exact strings (`PG-OD-05` Condition 1), and
 * - retaining `pg-types` native `BOOLEAN` (`16`) and `JSON`/`JSONB` (`114`, `3802`) parsing.
 */
export function createPgTypeOverrides(): pg.TypeOverrides {
  const overrides = new TypeOverrides();
  overrides.setTypeParser(PG_OID_INT8, parsePgSafeInt8);
  overrides.setTypeParser(PG_OID_INT8_ARRAY, (value: string) =>
    parsePgFlatArray(value, parsePgSafeInt8),
  );
  overrides.setTypeParser(PG_OID_DATE, parsePgDateString);
  overrides.setTypeParser(PG_OID_DATE_ARRAY, (value: string) =>
    parsePgFlatArray(value, parsePgDateString),
  );
  overrides.setTypeParser(PG_OID_TIMESTAMPTZ, formatPgTimestamptzUtc);
  overrides.setTypeParser(PG_OID_TIMESTAMPTZ_ARRAY, (value: string) =>
    parsePgFlatArray(value, formatPgTimestamptzUtc),
  );
  return overrides;
}

const PG_JSONB_BRAND = Symbol.for("urmed.pgJsonbParam");

export interface PgJsonbParam {
  readonly [PG_JSONB_BRAND]: true;
  readonly serialized: string;
}

/**
 * Marks a value for explicit JSON serialization when bound into a PostgreSQL `JSONB` /
 * `JSON` parameter. Needed for JS arrays (`[1, 2]`), primitives, or nullable JSON values
 * so `pg` does not serialize JS arrays as PostgreSQL `ARRAY[...]` literals.
 */
export function pgJsonb(value: unknown): PgJsonbParam {
  if (value === undefined) {
    throw new TypeError("Cannot bind undefined as a PostgreSQL JSONB parameter");
  }
  const serialized = JSON.stringify(value);
  if (serialized === undefined) {
    throw new TypeError("Value is not JSON-serializable for PostgreSQL JSONB");
  }
  return {
    [PG_JSONB_BRAND]: true,
    serialized,
  };
}

export function isPgJsonbParam(value: unknown): value is PgJsonbParam {
  return Boolean(
    value
    && typeof value === "object"
    && PG_JSONB_BRAND in value
    && (value as PgJsonbParam)[PG_JSONB_BRAND] === true,
  );
}

export type DbParamPrimitive = string | number | boolean | null | Uint8Array | Date | PgJsonbParam;
export type DbParamValue = DbParamPrimitive | Record<string, unknown> | readonly unknown[];

function normalizeSinglePgParam(value: unknown, index: number): unknown {
  if (value === undefined) {
    throw new TypeError(
      `PostgreSQL parameter $${index + 1} cannot be undefined; pass null explicitly for SQL NULL`,
    );
  }
  if (value === null) return null;
  if (isPgJsonbParam(value)) return value.serialized;

  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new RangeError(`PostgreSQL parameter $${index + 1} must be a finite number`);
    }
    return value;
  }
  if (typeof value === "bigint") {
    if (value < MIN_SAFE_BIGINT || value > MAX_SAFE_BIGINT) {
      throw new RangeError(
        `PostgreSQL bigint parameter $${index + 1} is outside JavaScript safe-integer range`,
      );
    }
    return Number(value);
  }
  const kind = typeof value;
  if (kind === "symbol" || kind === "function") {
    throw new TypeError(`Unsupported PostgreSQL parameter type "${kind}" at $${index + 1}`);
  }
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      throw new RangeError(`Invalid Date passed for PostgreSQL parameter $${index + 1}`);
    }
    return value.toISOString();
  }
  if (value instanceof Uint8Array) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item, elemIdx) =>
      normalizeSinglePgParam(item, index + elemIdx * 0),
    );
  }
  // Plain object: serialize consistently for JSONB / JSON parameters
  return JSON.stringify(value);
}

/**
 * Validates and normalizes bound SQL parameters before passing them to `pg`:
 * - rejects `undefined`, `NaN`, `±Infinity`, `symbol`, `function`, and unsafe `bigint`,
 * - converts `Date` values to UTC ISO strings (avoiding process-local timezone offsets),
 * - unwraps `pgJsonb(...)` and plain objects to JSON strings, and
 * - preserves arrays for native PostgreSQL `= ANY($n)` parameters.
 */
export function normalizePgParams(params: readonly unknown[] = []): unknown[] {
  if (!Array.isArray(params)) {
    throw new TypeError("Query parameters must be passed as an array");
  }
  return params.map((value, idx) => normalizeSinglePgParam(value, idx));
}

import type { DbClient } from "../db/client.ts";
import { shortLocation } from "./admin-registrations.ts";
import { isStrictIsoDate } from "./date-controls.ts";

/**
 * Read-only views of `ledger_entries` for administrators. It posts nothing.
 *
 * Each transaction is recorded as matching debit and credit lines against account
 * codes, so a store's debits and credits are expected to be equal. There are no
 * opening balances, no chart of accounts and no billed/received/outstanding
 * measure; an account's balance here is only the sum of its recorded lines.
 */
type Database = D1Database | DbClient;
type Row = Record<string, unknown>;
const isPg = (db: Database): db is DbClient => "engine" in db && db.engine === "postgres";
/** Store id 0 stands for entries not tied to any store (platform expenses). */
export const PLATFORM_LEDGER_ID = 0;

export class StoreLedgerError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "StoreLedgerError";
    this.status = status;
  }
}

async function run(db: Database, sql: string, params: unknown[]): Promise<Row[]> {
  if (isPg(db)) {
    let index = 0;
    return (await db.query<Row>(sql.replace(/\?/g, () => `$${++index}`), params)).rows;
  }
  return (await db.prepare(sql).bind(...params).all<Row>()).results;
}

function integer(value: string | null, fallback: number, minimum: number, maximum: number) {
  if (value === null || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < minimum || parsed > maximum) throw new StoreLedgerError("The page requested is not valid");
  return parsed;
}

function period(parameters: URLSearchParams) {
  const dateFrom = parameters.get("dateFrom") ?? "";
  const dateTo = parameters.get("dateTo") ?? "";
  if ((dateFrom && !isStrictIsoDate(dateFrom)) || (dateTo && !isStrictIsoDate(dateTo))) throw new StoreLedgerError("Dates must be written as YYYY-MM-DD");
  if (dateFrom && dateTo && dateFrom > dateTo) throw new StoreLedgerError("The start date must not be after the end date");
  return { dateFrom, dateTo };
}

/** `entry_date >= ?` clauses for the chosen period. */
function periodSql(db: Database, { dateFrom, dateTo }: { dateFrom: string; dateTo: string }, column = "entry_date") {
  const placeholder = isPg(db) ? "?::date" : "?";
  const clauses: string[] = [];
  const params: string[] = [];
  if (dateFrom) { clauses.push(`${column} >= ${placeholder}`); params.push(dateFrom); }
  if (dateTo) { clauses.push(`${column} <= ${placeholder}`); params.push(dateTo); }
  return { clauses, params };
}

const day = (value: unknown) => (value instanceof Date ? value.toISOString().slice(0, 10) : String(value ?? "").slice(0, 10));
const dateText = (db: Database, column: string) => (isPg(db) ? `${column}::text` : column);

export async function listStoreLedgers(db: Database, url: URL) {
  const parameters = url.searchParams;
  const dates = period(parameters);
  const query = String(parameters.get("q") ?? "").trim().slice(0, 100).toLowerCase();
  const store = parameters.get("store") ? integer(parameters.get("store"), 0, 0, 1_000_000_000) : null;
  const page = integer(parameters.get("page"), 1, 1, 100_000);
  const pageSize = integer(parameters.get("pageSize"), 25, 5, 100);
  const within = periodSql(db, dates);

  const [totals, vendors] = await Promise.all([
    run(db, `SELECT COALESCE(vendor_id, 0) AS store_id, COUNT(*) AS entries, SUM(debit_paise) AS debit, SUM(credit_paise) AS credit,
        ${dateText(db, "MAX(entry_date)")} AS last_entry
      FROM ledger_entries ${within.clauses.length ? `WHERE ${within.clauses.join(" AND ")}` : ""} GROUP BY COALESCE(vendor_id, 0)`, within.params),
    run(db, "SELECT id, business_name, owner_name, phone, email, address FROM vendors ORDER BY lower(business_name), id", []),
  ]);
  const totalFor = new Map(totals.map((row) => [Number(row.store_id), row]));
  const figures = (id: number) => {
    const row = totalFor.get(id);
    return { entries: Number(row?.entries ?? 0), debitPaise: Number(row?.debit ?? 0), creditPaise: Number(row?.credit ?? 0), lastEntry: row ? day(row.last_entry) : "" };
  };
  const all = vendors.map((vendor) => ({
    storeId: Number(vendor.id),
    name: String(vendor.business_name),
    location: shortLocation(vendor.address),
    search: [vendor.business_name, vendor.owner_name, vendor.phone, vendor.email].join(" ").toLowerCase(),
    ...figures(Number(vendor.id)),
  }));
  if (totalFor.has(PLATFORM_LEDGER_ID)) {
    all.push({ storeId: PLATFORM_LEDGER_ID, name: "Platform (no store)", location: "", search: "platform (no store)", ...figures(PLATFORM_LEDGER_ID) });
  }
  const matched = all.filter((row) => (store === null || row.storeId === store) && (!query || row.search.includes(query)))
    // Stores with activity first, then by name.
    .sort((a, b) => Number(b.entries > 0) - Number(a.entries > 0) || a.name.localeCompare(b.name));
  const sum = (key: "entries" | "debitPaise" | "creditPaise") => all.reduce((total, row) => total + row[key], 0);

  return {
    filters: { query, store, ...dates },
    // Cards cover every ledger in the period, whatever is being searched.
    summary: {
      stores: vendors.length,
      storesWithEntries: all.filter((row) => row.storeId !== PLATFORM_LEDGER_ID && row.entries > 0).length,
      entries: sum("entries"), debitPaise: sum("debitPaise"), creditPaise: sum("creditPaise"),
    },
    options: all.map((row) => ({ storeId: row.storeId, name: row.name })),
    stores: matched.slice((page - 1) * pageSize, page * pageSize).map(({ storeId, name, location, entries, debitPaise, creditPaise, lastEntry }) =>
      ({ storeId, name, location, entries, debitPaise, creditPaise, lastEntry })),
    pagination: { page, pageSize, total: matched.length, totalPages: Math.max(1, Math.ceil(matched.length / pageSize)) },
  };
}

export async function loadStoreLedger(db: Database, storeId: number, url: URL) {
  const parameters = url.searchParams;
  const dates = period(parameters);
  const account = String(parameters.get("account") ?? "").trim().slice(0, 60);
  if (account && !/^[A-Z0-9_]+$/.test(account)) throw new StoreLedgerError("That account is not valid");
  const page = integer(parameters.get("page"), 1, 1, 100_000);
  const pageSize = integer(parameters.get("pageSize"), 25, 5, 100);

  let name = "Platform (no store)";
  let location = "";
  if (storeId !== PLATFORM_LEDGER_ID) {
    const vendor = (await run(db, "SELECT business_name, address FROM vendors WHERE id = ?", [storeId]))[0];
    if (!vendor) throw new StoreLedgerError("Store was not found", 404);
    name = String(vendor.business_name);
    location = shortLocation(vendor.address);
  }
  const owner = storeId === PLATFORM_LEDGER_ID ? { sql: "vendor_id IS NULL", params: [] as unknown[] } : { sql: "vendor_id = ?", params: [storeId] };
  const within = periodSql(db, dates);
  const scope = [owner.sql, ...within.clauses].join(" AND ");
  const scopeParams = [...owner.params, ...within.params];
  const accountSql = account ? " AND account_code = ?" : "";
  const accountParams = account ? [account] : [];

  // With one account chosen, each line also gets that account's total up to and
  // including it, counted from its first recorded entry (not only the period).
  const source = account
    ? `(SELECT *, SUM(debit_paise - credit_paise) OVER (ORDER BY entry_date, id) AS running FROM ledger_entries WHERE ${owner.sql} AND account_code = ?) AS ledger`
    : "ledger_entries AS ledger";
  const sourceParams = account ? [...owner.params, account] : [];

  const [accounts, count, entries] = await Promise.all([
    run(db, `SELECT account_code, COUNT(*) AS entries, SUM(debit_paise) AS debit, SUM(credit_paise) AS credit
      FROM ledger_entries WHERE ${scope} GROUP BY account_code ORDER BY account_code`, scopeParams),
    run(db, `SELECT COUNT(*) AS total FROM ledger_entries WHERE ${scope}${accountSql}`, [...scopeParams, ...accountParams]),
    run(db, `SELECT id, ${dateText(db, "entry_date")} AS entry_date, account_code, description, debit_paise, credit_paise, reference_type, reference_id
        ${account ? ", running" : ""}
      FROM ${source} WHERE ${scope}${accountSql} ORDER BY ledger.entry_date DESC, id DESC LIMIT ? OFFSET ?`,
    [...sourceParams, ...scopeParams, ...accountParams, pageSize, (page - 1) * pageSize]),
  ]);
  const byAccount = accounts.map((row) => ({
    accountCode: String(row.account_code), entries: Number(row.entries), debitPaise: Number(row.debit), creditPaise: Number(row.credit),
    netPaise: Number(row.debit) - Number(row.credit),
  }));
  const total = Number(count[0]?.total ?? 0);
  return {
    store: { storeId, name, location },
    filters: { account, ...dates },
    totals: byAccount.reduce((sum, row) => ({ entries: sum.entries + row.entries, debitPaise: sum.debitPaise + row.debitPaise, creditPaise: sum.creditPaise + row.creditPaise }), { entries: 0, debitPaise: 0, creditPaise: 0 }),
    accounts: byAccount,
    entries: entries.map((row) => ({
      id: Number(row.id), date: day(row.entry_date), accountCode: String(row.account_code), description: String(row.description),
      debitPaise: Number(row.debit_paise), creditPaise: Number(row.credit_paise), referenceType: String(row.reference_type),
      referenceId: row.reference_id === null || row.reference_id === undefined ? null : Number(row.reference_id),
      runningPaise: account ? Number(row.running) : null,
    })),
    pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
  };
}

export type StoreLedgerDirectory = Awaited<ReturnType<typeof listStoreLedgers>>;
export type StoreLedger = Awaited<ReturnType<typeof loadStoreLedger>>;

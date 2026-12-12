import type { DbClient, DbTransaction } from "../db/client.ts";
import { resolvePlatformAccountingMode, resolveVendorAccountingMode } from "./gl-cutover.ts";
import { GlDomainError, isPgDb, type GlEntityScope } from "./gl-shared.ts";

/**
 * Read-only accounting reports (trial balance, profit and loss, balance sheet, account ledger).
 * They only SELECT from the General Ledger tables. Nothing here posts, changes or closes anything.
 * Every report is a draft for review until the chartered accountant signs it off.
 */
export type ReportDb = D1Database | DbClient | DbTransaction;

export type ReportScope = { entityScope: GlEntityScope; vendorId: number | null };

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function requireReportDate(value: string | null | undefined, label: string, fallback: string): string {
  const text = (value ?? "").trim() || fallback;
  if (!ISO_DATE.test(text) || Number.isNaN(Date.parse(`${text}T00:00:00Z`))) {
    throw new GlDomainError(`${label} must be a date like 2026-12-31`, 400, "report_invalid_date");
  }
  return text;
}

/** Runs one SELECT on D1 or PostgreSQL. `?` placeholders become `$1, $2…` for PostgreSQL. */
async function select<T extends Record<string, unknown>>(db: ReportDb, sql: string, params: unknown[]): Promise<T[]> {
  if (isPgDb(db)) {
    let n = 0;
    const text = sql.replace(/\?/g, () => `$${++n}`);
    return (await db.query<T>(text, params)).rows;
  }
  const result = await (db as D1Database).prepare(sql).bind(...params).all<T>();
  return result.results ?? [];
}

const num = (value: unknown) => Number(value ?? 0);

// Posted entries and the entries later reversed both count, so a reversal nets to zero. Drafts never count.
function scopeClause(scope: ReportScope): { sql: string; params: unknown[] } {
  return scope.entityScope === "vendor"
    ? { sql: "je.entity_scope = 'vendor' AND je.vendor_id = ?", params: [scope.vendorId] }
    : { sql: "je.entity_scope = 'platform' AND je.vendor_id IS NULL", params: [] };
}

export type AccountBalance = {
  code: string;
  name: string;
  accountType: "asset" | "liability" | "equity" | "revenue" | "expense";
  debitPaise: number;
  creditPaise: number;
};

async function balancesBetween(db: ReportDb, scope: ReportScope, fromDate: string | null, toDate: string): Promise<AccountBalance[]> {
  const s = scopeClause(scope);
  const params: unknown[] = [...s.params];
  let dates: string;
  if (fromDate) { dates = "jl.entry_date >= ? AND jl.entry_date <= ?"; params.push(fromDate, toDate); }
  else { dates = "jl.entry_date <= ?"; params.push(toDate); }
  const rows = await select<{ code: string; name: string; accountType: AccountBalance["accountType"]; debit: number; credit: number }>(db, `
    SELECT a.code AS code, a.name AS name, a.account_type AS "accountType",
           COALESCE(SUM(jl.debit_paise), 0) AS debit, COALESCE(SUM(jl.credit_paise), 0) AS credit
    FROM journal_entry_lines jl
    JOIN journal_entries je ON je.id = jl.journal_entry_id
    JOIN chart_of_accounts a ON a.id = jl.account_id
    WHERE ${s.sql} AND je.status IN ('posted', 'reversed') AND ${dates}
    GROUP BY a.code, a.name, a.account_type
    ORDER BY a.code
  `, params);
  return rows.map((row) => ({ code: String(row.code), name: String(row.name), accountType: row.accountType, debitPaise: num(row.debit), creditPaise: num(row.credit) }));
}

export type TrialBalance = {
  asOf: string;
  rows: Array<{ code: string; name: string; accountType: AccountBalance["accountType"]; debitPaise: number; creditPaise: number }>;
  totalDebitPaise: number;
  totalCreditPaise: number;
  differencePaise: number;
  balanced: boolean;
};

/** Each account's net balance as at a date, on the debit or the credit side. */
export async function trialBalance(db: ReportDb, scope: ReportScope, asOf: string): Promise<TrialBalance> {
  const balances = await balancesBetween(db, scope, null, asOf);
  const rows = balances.map((balance) => {
    const net = balance.debitPaise - balance.creditPaise;
    return { code: balance.code, name: balance.name, accountType: balance.accountType, debitPaise: net > 0 ? net : 0, creditPaise: net < 0 ? -net : 0 };
  }).filter((row) => row.debitPaise !== 0 || row.creditPaise !== 0);
  const totalDebitPaise = rows.reduce((sum, row) => sum + row.debitPaise, 0);
  const totalCreditPaise = rows.reduce((sum, row) => sum + row.creditPaise, 0);
  return { asOf, rows, totalDebitPaise, totalCreditPaise, differencePaise: totalDebitPaise - totalCreditPaise, balanced: totalDebitPaise === totalCreditPaise };
}

export type ProfitAndLoss = {
  fromDate: string;
  toDate: string;
  income: Array<{ code: string; name: string; amountPaise: number }>;
  costs: Array<{ code: string; name: string; amountPaise: number }>;
  totalIncomePaise: number;
  totalCostsPaise: number;
  profitPaise: number;
};

export async function profitAndLoss(db: ReportDb, scope: ReportScope, fromDate: string, toDate: string): Promise<ProfitAndLoss> {
  const balances = await balancesBetween(db, scope, fromDate, toDate);
  const income = balances.filter((b) => b.accountType === "revenue").map((b) => ({ code: b.code, name: b.name, amountPaise: b.creditPaise - b.debitPaise })).filter((r) => r.amountPaise !== 0);
  const costs = balances.filter((b) => b.accountType === "expense").map((b) => ({ code: b.code, name: b.name, amountPaise: b.debitPaise - b.creditPaise })).filter((r) => r.amountPaise !== 0);
  const totalIncomePaise = income.reduce((sum, row) => sum + row.amountPaise, 0);
  const totalCostsPaise = costs.reduce((sum, row) => sum + row.amountPaise, 0);
  return { fromDate, toDate, income, costs, totalIncomePaise, totalCostsPaise, profitPaise: totalIncomePaise - totalCostsPaise };
}

export type BalanceSheet = {
  asOf: string;
  owns: Array<{ code: string; name: string; amountPaise: number }>;
  owes: Array<{ code: string; name: string; amountPaise: number }>;
  yours: Array<{ code: string; name: string; amountPaise: number }>;
  totalOwnsPaise: number;
  totalOwesPaise: number;
  totalYoursPaise: number;
  /** Owns minus (owes plus yours). Zero when the sheet agrees. */
  differencePaise: number;
  balanced: boolean;
};

/** Everything up to a date. Profit to date is part of what is yours. */
export async function balanceSheet(db: ReportDb, scope: ReportScope, asOf: string): Promise<BalanceSheet> {
  const balances = await balancesBetween(db, scope, null, asOf);
  const owns = balances.filter((b) => b.accountType === "asset").map((b) => ({ code: b.code, name: b.name, amountPaise: b.debitPaise - b.creditPaise })).filter((r) => r.amountPaise !== 0);
  const owes = balances.filter((b) => b.accountType === "liability").map((b) => ({ code: b.code, name: b.name, amountPaise: b.creditPaise - b.debitPaise })).filter((r) => r.amountPaise !== 0);
  const yours = balances.filter((b) => b.accountType === "equity").map((b) => ({ code: b.code, name: b.name, amountPaise: b.creditPaise - b.debitPaise })).filter((r) => r.amountPaise !== 0);
  const profit = balances.filter((b) => b.accountType === "revenue").reduce((sum, b) => sum + b.creditPaise - b.debitPaise, 0)
    - balances.filter((b) => b.accountType === "expense").reduce((sum, b) => sum + b.debitPaise - b.creditPaise, 0);
  if (profit !== 0) yours.push({ code: "", name: "Profit to date", amountPaise: profit });
  const totalOwnsPaise = owns.reduce((sum, row) => sum + row.amountPaise, 0);
  const totalOwesPaise = owes.reduce((sum, row) => sum + row.amountPaise, 0);
  const totalYoursPaise = yours.reduce((sum, row) => sum + row.amountPaise, 0);
  const differencePaise = totalOwnsPaise - (totalOwesPaise + totalYoursPaise);
  return { asOf, owns, owes, yours, totalOwnsPaise, totalOwesPaise, totalYoursPaise, differencePaise, balanced: differencePaise === 0 };
}

export type LedgerEntry = {
  journalNumber: string;
  entryDate: string;
  narration: string;
  memo: string;
  debitPaise: number;
  creditPaise: number;
  /** Running balance on the account's own normal side, after this entry. */
  balancePaise: number;
  entryType: string;
  status: string;
  source: string;
};

export type AccountLedger = {
  account: { code: string; name: string; accountType: AccountBalance["accountType"]; normalBalance: "debit" | "credit" };
  fromDate: string;
  toDate: string;
  openingPaise: number;
  entries: LedgerEntry[];
  closingPaise: number;
  truncated: boolean;
};

const SOURCE_NAMES: Record<string, string> = {
  orders: "Order", cod_collections: "Cash collection", cod_remittances: "Rider deposit", cod_discrepancies: "Rider shortage",
  razorpay_settlements: "Razorpay payout", purchase_orders: "Purchase", sales_returns: "Customer return", payments: "Payment", refunds: "Refund",
};
const sourceName = (table: string, id: number, event: string) => `${SOURCE_NAMES[table] ?? table.replaceAll("_", " ")} ${id}${event ? ` (${event.replaceAll("_", " ")})` : ""}`;

const LEDGER_LIMIT = 500;

/** Every entry behind one account's number, with a running balance. */
export async function accountLedger(db: ReportDb, scope: ReportScope, code: string, fromDate: string, toDate: string): Promise<AccountLedger> {
  const accounts = await select<{ code: string; name: string; accountType: AccountBalance["accountType"]; normalBalance: "debit" | "credit" }>(
    db, `SELECT code, name, account_type AS "accountType", normal_balance AS "normalBalance" FROM chart_of_accounts WHERE code = ?`, [code]);
  const account = accounts[0];
  if (!account) throw new GlDomainError("That account does not exist", 404, "report_account_not_found");
  const s = scopeClause(scope);
  const sign = account.normalBalance === "debit" ? 1 : -1;
  const before = await select<{ debit: number; credit: number }>(db, `
    SELECT COALESCE(SUM(jl.debit_paise), 0) AS debit, COALESCE(SUM(jl.credit_paise), 0) AS credit
    FROM journal_entry_lines jl JOIN journal_entries je ON je.id = jl.journal_entry_id JOIN chart_of_accounts a ON a.id = jl.account_id
    WHERE ${s.sql} AND je.status IN ('posted', 'reversed') AND a.code = ? AND jl.entry_date < ?`, [...s.params, code, fromDate]);
  const openingPaise = sign * (num(before[0]?.debit) - num(before[0]?.credit));
  const lines = await select<{
    journalNumber: string; entryDate: string; narration: string; memo: string; debit: number; credit: number; entryType: string; status: string;
    sourceTable: string | null; sourceId: number | null; postingEvent: string | null;
  }>(db, `
    SELECT je.journal_number AS "journalNumber", jl.entry_date AS "entryDate", je.narration AS narration, jl.line_memo AS memo,
           jl.debit_paise AS debit, jl.credit_paise AS credit, je.entry_type AS "entryType", je.status AS status,
           src.source_table AS "sourceTable", src.source_id AS "sourceId", src.posting_event AS "postingEvent"
    FROM journal_entry_lines jl
    JOIN journal_entries je ON je.id = jl.journal_entry_id
    JOIN chart_of_accounts a ON a.id = jl.account_id
    LEFT JOIN journal_entry_sources src ON src.journal_entry_id = je.id
    WHERE ${s.sql} AND je.status IN ('posted', 'reversed') AND a.code = ? AND jl.entry_date >= ? AND jl.entry_date <= ?
    ORDER BY jl.entry_date, je.id, jl.line_number
    LIMIT ${LEDGER_LIMIT + 1}`, [...s.params, code, fromDate, toDate]);
  const truncated = lines.length > LEDGER_LIMIT;
  let running = openingPaise;
  const entries = lines.slice(0, LEDGER_LIMIT).map((line) => {
    running += sign * (num(line.debit) - num(line.credit));
    return {
      journalNumber: String(line.journalNumber), entryDate: String(line.entryDate), narration: String(line.narration), memo: String(line.memo ?? ""),
      debitPaise: num(line.debit), creditPaise: num(line.credit), balancePaise: running, entryType: String(line.entryType), status: String(line.status),
      source: line.sourceTable ? sourceName(String(line.sourceTable), num(line.sourceId), String(line.postingEvent ?? "")) : "",
    };
  });
  return { account, fromDate, toDate, openingPaise, entries, closingPaise: running, truncated };
}

export type Readiness = {
  checks: Array<{ key: string; label: string; ok: boolean | null; detail: string }>;
  mode: "legacy" | "gl";
  hasPostedEntries: boolean;
  hasOpeningBalances: boolean;
  balanced: boolean;
  /** What each report may show. The balance sheet needs all the checks the system can make itself. */
  reports: { trialBalance: "draft" | "empty"; profitAndLoss: "draft" | "empty"; balanceSheet: "locked" | "draft"; ledger: "open" };
  accounts: Array<{ code: string; name: string; accountType: string }>;
};

export async function readiness(db: ReportDb, scope: ReportScope, asOf: string): Promise<Readiness> {
  const mode = (scope.entityScope === "vendor" ? await resolveVendorAccountingMode(db, scope.vendorId as number) : await resolvePlatformAccountingMode(db)).mode;
  const s = scopeClause(scope);
  const periods = await select<{ n: number }>(db, scope.entityScope === "vendor"
    ? "SELECT COUNT(*) AS n FROM accounting_periods WHERE entity_scope = 'vendor' AND vendor_id = ? AND status = 'open'"
    : "SELECT COUNT(*) AS n FROM accounting_periods WHERE entity_scope = 'platform' AND vendor_id IS NULL AND status = 'open'", scope.entityScope === "vendor" ? [scope.vendorId] : []);
  const posted = await select<{ n: number }>(db, `SELECT COUNT(*) AS n FROM journal_entries je WHERE ${s.sql} AND je.status IN ('posted', 'reversed')`, s.params);
  const opening = await select<{ n: number }>(db, `SELECT COUNT(*) AS n FROM journal_entries je WHERE ${s.sql} AND je.entry_type = 'opening_balance' AND je.status IN ('posted', 'reversed')`, s.params);
  const accounts = await select<{ code: string; name: string; accountType: string }>(db, `SELECT code, name, account_type AS "accountType" FROM chart_of_accounts WHERE NOT is_group AND active ORDER BY code`, []);
  const hasPostedEntries = num(posted[0]?.n) > 0;
  const hasOpeningBalances = num(opening[0]?.n) > 0;
  const tb = await trialBalance(db, scope, asOf);
  const openPeriods = num(periods[0]?.n);
  const checks: Readiness["checks"] = [
    { key: "periods", label: "Accounting periods are set up", ok: openPeriods > 0, detail: openPeriods > 0 ? `${openPeriods} open period${openPeriods === 1 ? "" : "s"}` : "No open period yet" },
    { key: "chart", label: "Your accountant has approved the chart of accounts", ok: null, detail: "Confirm this with your accountant. The default list is in use." },
    { key: "opening", label: "Opening balances are entered", ok: hasOpeningBalances, detail: hasOpeningBalances ? "Opening balances are in the ledger" : "None entered yet" },
    { key: "mode", label: "Accounting is switched on", ok: mode === "gl", detail: mode === "gl" ? "Sales and payments post to the ledger" : "Sales are not posted to the ledger yet" },
    { key: "balanced", label: "Debits equal credits", ok: hasPostedEntries ? tb.balanced : null, detail: hasPostedEntries ? (tb.balanced ? "They match" : `They differ by ${tb.differencePaise}`) : "Nothing to check yet" },
  ];
  const unlocked = hasOpeningBalances && mode === "gl" && tb.balanced && hasPostedEntries;
  return {
    checks, mode, hasPostedEntries, hasOpeningBalances, balanced: tb.balanced,
    reports: { trialBalance: hasPostedEntries ? "draft" : "empty", profitAndLoss: hasPostedEntries ? "draft" : "empty", balanceSheet: unlocked ? "draft" : "locked", ledger: "open" },
    accounts,
  };
}

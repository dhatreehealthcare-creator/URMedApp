import {
  GlDomainError,
  isUniqueConstraintError,
  prepareAccountingAuditStatement,
} from "./gl-shared.ts";

export type AccountType = "asset" | "liability" | "equity" | "revenue" | "expense";
export type NormalBalance = "debit" | "credit";
export type CoaScope = "vendor" | "platform" | "both";
export type ControlSubledger =
  | ""
  | "customer_ar"
  | "supplier_ap"
  | "inventory"
  | "razorpay"
  | "cod_rider"
  | "gst_output"
  | "gst_input";

export type CanonicalCoaDefinition = {
  code: string;
  parentCode: string | null;
  name: string;
  accountType: AccountType;
  subType: string;
  normalBalance: NormalBalance;
  entityScope: CoaScope;
  isGroup: 0 | 1;
  controlSubledger: ControlSubledger;
};

export type ChartOfAccountRow = {
  id: number;
  code: string;
  parentId: number | null;
  name: string;
  accountType: AccountType;
  subType: string;
  normalBalance: NormalBalance;
  entityScope: CoaScope;
  isGroup: number;
  controlSubledger: ControlSubledger;
  active: number;
  systemLocked: number;
  createdAt: string;
};

const VALID_SUB_TYPE_RE = /^[a-z0-9_]{2,48}$/;
const VALID_CODE_RE = /^[A-Za-z0-9._-]{2,24}$/;
const ALLOWED_CONTROL_SUBLEDGERS = new Set<ControlSubledger>([
  "",
  "customer_ar",
  "supplier_ap",
  "inventory",
  "razorpay",
  "cod_rider",
  "gst_output",
  "gst_input",
]);

/**
 * Canonical Stage 2C Chart of Accounts specification in strict parent-before-child order.
 * Mirrors docs/audit/STAGE-2C-CHART-OF-ACCOUNTS.md and drizzle/0051_stage2c_gl_foundation.sql.
 */
export const CANONICAL_COA_ACCOUNTS: readonly CanonicalCoaDefinition[] = [
  // Pass 0: Root Group Headers
  { code: "1000", parentCode: null, name: "Assets", accountType: "asset", subType: "header", normalBalance: "debit", entityScope: "both", isGroup: 1, controlSubledger: "" },
  { code: "2000", parentCode: null, name: "Liabilities", accountType: "liability", subType: "header", normalBalance: "credit", entityScope: "both", isGroup: 1, controlSubledger: "" },
  { code: "3000", parentCode: null, name: "Equity", accountType: "equity", subType: "header", normalBalance: "credit", entityScope: "both", isGroup: 1, controlSubledger: "" },
  { code: "4000", parentCode: null, name: "Revenue", accountType: "revenue", subType: "header", normalBalance: "credit", entityScope: "both", isGroup: 1, controlSubledger: "" },
  { code: "5000", parentCode: null, name: "Direct Costs & Expenses", accountType: "expense", subType: "header", normalBalance: "debit", entityScope: "both", isGroup: 1, controlSubledger: "" },

  // Pass 1: Level-1 Groups & Direct Leaves
  { code: "1010", parentCode: "1000", name: "Cash and Bank Balances", accountType: "asset", subType: "cash_group", normalBalance: "debit", entityScope: "both", isGroup: 1, controlSubledger: "" },
  { code: "1100", parentCode: "1000", name: "Payment & Delivery Clearing Assets", accountType: "asset", subType: "clearing_group", normalBalance: "debit", entityScope: "both", isGroup: 1, controlSubledger: "" },
  { code: "1200", parentCode: "1000", name: "Receivables", accountType: "asset", subType: "ar_group", normalBalance: "debit", entityScope: "vendor", isGroup: 1, controlSubledger: "" },
  { code: "1300", parentCode: "1000", name: "Merchandise Inventory", accountType: "asset", subType: "inventory_group", normalBalance: "debit", entityScope: "vendor", isGroup: 1, controlSubledger: "" },
  { code: "1500", parentCode: "1000", name: "GST Input Tax Credit & Indirect Tax Assets", accountType: "asset", subType: "gst_input_group", normalBalance: "debit", entityScope: "both", isGroup: 1, controlSubledger: "" },
  { code: "2010", parentCode: "2000", name: "Trade & Operating Payables", accountType: "liability", subType: "ap_group", normalBalance: "credit", entityScope: "both", isGroup: 1, controlSubledger: "" },
  { code: "2100", parentCode: "2000", name: "Customer Liabilities & Unearned Revenue", accountType: "liability", subType: "customer_liability_group", normalBalance: "credit", entityScope: "vendor", isGroup: 1, controlSubledger: "" },
  { code: "2200", parentCode: "2000", name: "Inter-Entity Platform / Vendor Settlement Clearing", accountType: "liability", subType: "settlement_clearing", normalBalance: "credit", entityScope: "both", isGroup: 0, controlSubledger: "" },
  { code: "2300", parentCode: "2000", name: "GST Output Tax Liabilities", accountType: "liability", subType: "gst_output_group", normalBalance: "credit", entityScope: "both", isGroup: 1, controlSubledger: "" },
  { code: "2400", parentCode: "2000", name: "Statutory & Payroll Deductions Payable (TDS / GST TDS)", accountType: "liability", subType: "statutory_payable", normalBalance: "credit", entityScope: "both", isGroup: 0, controlSubledger: "" },
  { code: "3010", parentCode: "3000", name: "Owner's Capital / Share Capital", accountType: "equity", subType: "capital", normalBalance: "credit", entityScope: "both", isGroup: 0, controlSubledger: "" },
  { code: "3020", parentCode: "3000", name: "Opening Balance Equity (Cutover Clearing Account)", accountType: "equity", subType: "opening_balance_equity", normalBalance: "credit", entityScope: "both", isGroup: 0, controlSubledger: "" },
  { code: "3030", parentCode: "3000", name: "Retained Earnings (Prior Closed Periods)", accountType: "equity", subType: "retained_earnings", normalBalance: "credit", entityScope: "both", isGroup: 0, controlSubledger: "" },
  { code: "3090", parentCode: "3000", name: "Owner Drawings / Distributions", accountType: "equity", subType: "drawings", normalBalance: "debit", entityScope: "vendor", isGroup: 0, controlSubledger: "" },
  { code: "4100", parentCode: "4000", name: "Pharmaceutical Sales Revenue (Tax-Exclusive)", accountType: "revenue", subType: "sales_group", normalBalance: "credit", entityScope: "vendor", isGroup: 1, controlSubledger: "" },
  { code: "4200", parentCode: "4000", name: "Sales Returns & Allowances (Contra-Revenue, Tax-Exclusive)", accountType: "revenue", subType: "sales_returns_group", normalBalance: "debit", entityScope: "vendor", isGroup: 1, controlSubledger: "" },
  { code: "4300", parentCode: "4000", name: "Other Operating Income", accountType: "revenue", subType: "other_income_group", normalBalance: "credit", entityScope: "both", isGroup: 1, controlSubledger: "" },
  { code: "5010", parentCode: "5000", name: "Cost of Goods Sold (COGS)", accountType: "expense", subType: "cogs_group", normalBalance: "debit", entityScope: "vendor", isGroup: 1, controlSubledger: "" },
  { code: "5100", parentCode: "5000", name: "Inventory Shrinkage, Expiry & Write-Offs", accountType: "expense", subType: "shrinkage_group", normalBalance: "debit", entityScope: "vendor", isGroup: 1, controlSubledger: "" },
  { code: "5200", parentCode: "5000", name: "Operating & Administrative Expenses", accountType: "expense", subType: "opex_group", normalBalance: "debit", entityScope: "both", isGroup: 1, controlSubledger: "" },
  { code: "5300", parentCode: "5000", name: "Payment Gateway & Banking Charges", accountType: "expense", subType: "finance_group", normalBalance: "debit", entityScope: "both", isGroup: 1, controlSubledger: "" },
  { code: "5900", parentCode: "5000", name: "Other Non-Creditable / Non-Operating Expenses", accountType: "expense", subType: "other_expense_group", normalBalance: "debit", entityScope: "both", isGroup: 1, controlSubledger: "" },

  // Pass 2: Level-2 Groups & Leaves
  { code: "1011", parentCode: "1010", name: "Cash on Hand (Store Counter / Petty Cash)", accountType: "asset", subType: "cash", normalBalance: "debit", entityScope: "both", isGroup: 0, controlSubledger: "" },
  { code: "1012", parentCode: "1010", name: "Bank Current Account (Settled Funds)", accountType: "asset", subType: "bank", normalBalance: "debit", entityScope: "both", isGroup: 0, controlSubledger: "" },
  { code: "1013", parentCode: "1010", name: "Bank Clearing (UPI / Card / NEFT / Cheque In-Transit)", accountType: "asset", subType: "bank_clearing", normalBalance: "debit", entityScope: "both", isGroup: 0, controlSubledger: "" },
  { code: "1110", parentCode: "1100", name: "Razorpay Payment Gateway Clearing", accountType: "asset", subType: "gateway_clearing", normalBalance: "debit", entityScope: "both", isGroup: 0, controlSubledger: "razorpay" },
  { code: "1120", parentCode: "1100", name: "COD Cash-in-Transit (Rider Custody Receivable)", accountType: "asset", subType: "cod_clearing", normalBalance: "debit", entityScope: "both", isGroup: 0, controlSubledger: "cod_rider" },
  { code: "1210", parentCode: "1200", name: "Accounts Receivable — Customer POS Credit", accountType: "asset", subType: "accounts_receivable", normalBalance: "debit", entityScope: "vendor", isGroup: 0, controlSubledger: "customer_ar" },
  { code: "1220", parentCode: "1200", name: "Supplier Debit / Overpayment Receivable", accountType: "asset", subType: "supplier_receivable", normalBalance: "debit", entityScope: "vendor", isGroup: 0, controlSubledger: "" },
  { code: "1310", parentCode: "1300", name: "Inventory — Saleable Pharmacy Stock (At Paid Cost)", accountType: "asset", subType: "inventory", normalBalance: "debit", entityScope: "vendor", isGroup: 0, controlSubledger: "inventory" },
  { code: "1320", parentCode: "1300", name: "Inventory — Quarantined / Damaged / Expired Stock (Pending Disposition)", accountType: "asset", subType: "inventory_quarantine", normalBalance: "debit", entityScope: "vendor", isGroup: 0, controlSubledger: "inventory" },
  { code: "1390", parentCode: "1300", name: "Allowance for Expired & Damaged Stock Impairment", accountType: "asset", subType: "inventory_reserve", normalBalance: "credit", entityScope: "vendor", isGroup: 0, controlSubledger: "" },
  { code: "1510", parentCode: "1500", name: "Eligible GST Input Tax Credit (Claimable ITC)", accountType: "asset", subType: "gst_input_eligible", normalBalance: "debit", entityScope: "both", isGroup: 1, controlSubledger: "" },
  { code: "1520", parentCode: "1500", name: "Provisional / Unmatched Input GST (Pending GSTR-2B / 180-Day Validation)", accountType: "asset", subType: "gst_input_provisional", normalBalance: "debit", entityScope: "both", isGroup: 1, controlSubledger: "" },
  { code: "1590", parentCode: "1500", name: "Electronic Cash Ledger Balance (GST Portal Deposit)", accountType: "asset", subType: "gst_cash_ledger", normalBalance: "debit", entityScope: "both", isGroup: 0, controlSubledger: "" },
  { code: "2011", parentCode: "2010", name: "Accounts Payable — Trade Suppliers", accountType: "liability", subType: "accounts_payable", normalBalance: "credit", entityScope: "vendor", isGroup: 0, controlSubledger: "supplier_ap" },
  { code: "2012", parentCode: "2010", name: "Accrued Expenses & Service Vendors Payable", accountType: "liability", subType: "expense_payable", normalBalance: "credit", entityScope: "both", isGroup: 0, controlSubledger: "" },
  { code: "2110", parentCode: "2100", name: "Customer Advances & Prepaid Order Deposits", accountType: "liability", subType: "customer_advances", normalBalance: "credit", entityScope: "vendor", isGroup: 0, controlSubledger: "" },
  { code: "2120", parentCode: "2100", name: "Customer Refunds Payable (Approved Return Pending Cash/Gateway Payout)", accountType: "liability", subType: "customer_refunds", normalBalance: "credit", entityScope: "vendor", isGroup: 0, controlSubledger: "" },
  { code: "2310", parentCode: "2300", name: "CGST Output Liability", accountType: "liability", subType: "cgst_output", normalBalance: "credit", entityScope: "both", isGroup: 0, controlSubledger: "gst_output" },
  { code: "2320", parentCode: "2300", name: "SGST Output Liability", accountType: "liability", subType: "sgst_output", normalBalance: "credit", entityScope: "both", isGroup: 0, controlSubledger: "gst_output" },
  { code: "2330", parentCode: "2300", name: "IGST Output Liability", accountType: "liability", subType: "igst_output", normalBalance: "credit", entityScope: "both", isGroup: 0, controlSubledger: "gst_output" },
  { code: "2390", parentCode: "2300", name: "GST Net Liability Settled / GSTR-3B Offset Clearing", accountType: "liability", subType: "gst_settlement", normalBalance: "credit", entityScope: "both", isGroup: 0, controlSubledger: "" },
  { code: "4110", parentCode: "4100", name: "Online Pharmacy Sales", accountType: "revenue", subType: "sales_online", normalBalance: "credit", entityScope: "vendor", isGroup: 0, controlSubledger: "" },
  { code: "4120", parentCode: "4100", name: "Counter POS Retail Sales", accountType: "revenue", subType: "sales_offline", normalBalance: "credit", entityScope: "vendor", isGroup: 0, controlSubledger: "" },
  { code: "4210", parentCode: "4200", name: "Sales Returns — Online Delivered Orders", accountType: "revenue", subType: "sales_returns_online", normalBalance: "debit", entityScope: "vendor", isGroup: 0, controlSubledger: "" },
  { code: "4220", parentCode: "4200", name: "Sales Returns — Counter POS Sales", accountType: "revenue", subType: "sales_returns_offline", normalBalance: "debit", entityScope: "vendor", isGroup: 0, controlSubledger: "" },
  { code: "4310", parentCode: "4300", name: "Delivery Fee Income (Tax-Exclusive)", accountType: "revenue", subType: "delivery_income", normalBalance: "credit", entityScope: "vendor", isGroup: 0, controlSubledger: "" },
  { code: "4320", parentCode: "4300", name: "Purchase Cash Discounts / Supplier Rebates", accountType: "revenue", subType: "purchase_discounts", normalBalance: "credit", entityScope: "vendor", isGroup: 0, controlSubledger: "" },
  { code: "4330", parentCode: "4300", name: "Inventory Cycle-Count Gain / Rounding Gain", accountType: "revenue", subType: "other_gain", normalBalance: "credit", entityScope: "both", isGroup: 0, controlSubledger: "" },
  { code: "5011", parentCode: "5010", name: "COGS — Medicines & Healthcare Products", accountType: "expense", subType: "cogs", normalBalance: "debit", entityScope: "vendor", isGroup: 0, controlSubledger: "" },
  { code: "5019", parentCode: "5010", name: "Legacy Periodic Purchases Clearing (Stage 2B Transition Only)", accountType: "expense", subType: "purchases_legacy", normalBalance: "debit", entityScope: "vendor", isGroup: 0, controlSubledger: "" },
  { code: "5110", parentCode: "5100", name: "Inventory Shrinkage & Damaged Stock Loss", accountType: "expense", subType: "shrinkage_loss", normalBalance: "debit", entityScope: "vendor", isGroup: 0, controlSubledger: "" },
  { code: "5120", parentCode: "5100", name: "Inventory Expiry & Quarantine Write-Off", accountType: "expense", subType: "expiry_loss", normalBalance: "debit", entityScope: "vendor", isGroup: 0, controlSubledger: "" },
  { code: "5130", parentCode: "5100", name: "Reversed ITC Expense on Written-Off Goods (Section 17(5)(h))", accountType: "expense", subType: "itc_reversal_loss", normalBalance: "debit", entityScope: "vendor", isGroup: 0, controlSubledger: "" },
  { code: "5210", parentCode: "5200", name: "Store Rent & Utilities", accountType: "expense", subType: "rent_utilities", normalBalance: "debit", entityScope: "both", isGroup: 0, controlSubledger: "" },
  { code: "5220", parentCode: "5200", name: "Salaries, Pharmacist Stipends & Staff Costs", accountType: "expense", subType: "payroll", normalBalance: "debit", entityScope: "both", isGroup: 0, controlSubledger: "" },
  { code: "5230", parentCode: "5200", name: "Logistics, Delivery & Packaging Expense", accountType: "expense", subType: "logistics_expense", normalBalance: "debit", entityScope: "both", isGroup: 0, controlSubledger: "" },
  { code: "5240", parentCode: "5200", name: "Software, Cloud & Infrastructure Hosting", accountType: "expense", subType: "tech_expense", normalBalance: "debit", entityScope: "both", isGroup: 0, controlSubledger: "" },
  { code: "5250", parentCode: "5200", name: "General Administrative & Miscellaneous Operating Expense", accountType: "expense", subType: "admin_expense", normalBalance: "debit", entityScope: "both", isGroup: 0, controlSubledger: "" },
  { code: "5310", parentCode: "5300", name: "Razorpay Payment Gateway MDR & Transaction Fees", accountType: "expense", subType: "gateway_fees", normalBalance: "debit", entityScope: "both", isGroup: 0, controlSubledger: "" },
  { code: "5320", parentCode: "5300", name: "COD Cash Shortage / Unrecoverable Rider Variance", accountType: "expense", subType: "cash_variance", normalBalance: "debit", entityScope: "both", isGroup: 0, controlSubledger: "" },
  { code: "5910", parentCode: "5900", name: "Ineligible / Blocked GST Input Tax (Section 17(5) / Rule 42-43)", accountType: "expense", subType: "blocked_itc_expense", normalBalance: "debit", entityScope: "both", isGroup: 0, controlSubledger: "" },
  { code: "5920", parentCode: "5900", name: "GST Interest, Late Fees & Penalties", accountType: "expense", subType: "tax_penalties", normalBalance: "debit", entityScope: "both", isGroup: 0, controlSubledger: "" },
  { code: "5990", parentCode: "5900", name: "Penny Rounding & Tax Allocation Variance", accountType: "expense", subType: "rounding", normalBalance: "debit", entityScope: "both", isGroup: 0, controlSubledger: "" },

  // Pass 3: Level-3 GST ITC Leaves
  { code: "1511", parentCode: "1510", name: "CGST Input Tax Credit Receivable", accountType: "asset", subType: "cgst_input", normalBalance: "debit", entityScope: "both", isGroup: 0, controlSubledger: "gst_input" },
  { code: "1512", parentCode: "1510", name: "SGST Input Tax Credit Receivable", accountType: "asset", subType: "sgst_input", normalBalance: "debit", entityScope: "both", isGroup: 0, controlSubledger: "gst_input" },
  { code: "1513", parentCode: "1510", name: "IGST Input Tax Credit Receivable", accountType: "asset", subType: "igst_input", normalBalance: "debit", entityScope: "both", isGroup: 0, controlSubledger: "gst_input" },
  { code: "1521", parentCode: "1520", name: "CGST Input Provisional", accountType: "asset", subType: "cgst_input_provisional", normalBalance: "debit", entityScope: "both", isGroup: 0, controlSubledger: "gst_input" },
  { code: "1522", parentCode: "1520", name: "SGST Input Provisional", accountType: "asset", subType: "sgst_input_provisional", normalBalance: "debit", entityScope: "both", isGroup: 0, controlSubledger: "gst_input" },
  { code: "1523", parentCode: "1520", name: "IGST Input Provisional", accountType: "asset", subType: "igst_input_provisional", normalBalance: "debit", entityScope: "both", isGroup: 0, controlSubledger: "gst_input" },
];

const COA_SELECT = `
  SELECT
    id, code, parent_id AS parentId, name, account_type AS accountType,
    sub_type AS subType, normal_balance AS normalBalance, entity_scope AS entityScope,
    is_group AS isGroup, control_subledger AS controlSubledger,
    active, system_locked AS systemLocked, created_at AS createdAt
  FROM chart_of_accounts
`;

export function isCoaAccountAllowedForScope(accountScope: CoaScope, targetScope: "vendor" | "platform") {
  return accountScope === "both" || accountScope === targetScope;
}

/**
 * Idempotently ensures all canonical Stage 2C Chart of Accounts rows exist without
 * modifying already-present codes.
 */
export async function seedDefaultChartOfAccounts(db: D1Database): Promise<{ total: number }> {
  const statements = CANONICAL_COA_ACCOUNTS.map((account) =>
    db.prepare(`
      INSERT OR IGNORE INTO chart_of_accounts (
        code, parent_id, name, account_type, sub_type, normal_balance,
        entity_scope, is_group, control_subledger, active, system_locked
      )
      VALUES (
        ?,
        ${account.parentCode ? "(SELECT id FROM chart_of_accounts WHERE code = ?)" : "NULL"},
        ?, ?, ?, ?, ?, ?, ?, 1, 1
      )
    `).bind(
      ...(account.parentCode
        ? [
            account.code,
            account.parentCode,
            account.name,
            account.accountType,
            account.subType,
            account.normalBalance,
            account.entityScope,
            account.isGroup,
            account.controlSubledger,
          ]
        : [
            account.code,
            account.name,
            account.accountType,
            account.subType,
            account.normalBalance,
            account.entityScope,
            account.isGroup,
            account.controlSubledger,
          ]),
    ),
  );
  await db.batch(statements);
  const countRow = await db.prepare("SELECT COUNT(*) AS count FROM chart_of_accounts").first<{ count: number }>();
  return { total: Number(countRow?.count ?? 0) };
}

export async function listChartOfAccounts(
  db: D1Database,
  filter?: {
    entityScope?: "vendor" | "platform" | "all";
    activeOnly?: boolean;
    includeGroups?: boolean;
  },
): Promise<ChartOfAccountRow[]> {
  const clauses: string[] = [];
  const params: unknown[] = [];
  const scope = filter?.entityScope ?? "all";
  if (scope === "vendor") {
    clauses.push("entity_scope IN ('vendor', 'both')");
  } else if (scope === "platform") {
    clauses.push("entity_scope IN ('platform', 'both')");
  } else if (scope !== "all") {
    throw new GlDomainError("Chart of Accounts scope filter is invalid", 400, "coa_invalid_scope_filter");
  }
  if (filter?.activeOnly) {
    clauses.push("active = 1");
  }
  if (filter?.includeGroups === false) {
    clauses.push("is_group = 0");
  }
  const whereClause = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const result = await db.prepare(`${COA_SELECT} ${whereClause} ORDER BY code ASC`).bind(...params).all<ChartOfAccountRow>();
  return result.results ?? [];
}

export async function getChartOfAccountByCode(db: D1Database, code: string): Promise<ChartOfAccountRow | null> {
  const normalized = code.trim();
  if (!normalized) return null;
  return await db.prepare(`${COA_SELECT} WHERE code = ?`).bind(normalized).first<ChartOfAccountRow>();
}

export async function getChartOfAccountById(db: D1Database, id: number): Promise<ChartOfAccountRow | null> {
  if (!Number.isInteger(id) || id < 1) return null;
  return await db.prepare(`${COA_SELECT} WHERE id = ?`).bind(id).first<ChartOfAccountRow>();
}

export type CreateChartOfAccountInput = {
  db: D1Database;
  actorProfileId: number;
  code: string;
  parentCode: string;
  name: string;
  subType: string;
  entityScope: CoaScope;
  normalBalance?: NormalBalance;
  controlSubledger?: ControlSubledger;
  requestId?: string;
};

export async function createChartOfAccount(input: CreateChartOfAccountInput): Promise<ChartOfAccountRow> {
  const code = String(input.code ?? "").trim();
  const parentCode = String(input.parentCode ?? "").trim();
  const name = String(input.name ?? "").trim();
  const subType = String(input.subType ?? "").trim().toLowerCase();
  const entityScope = String(input.entityScope ?? "").trim() as CoaScope;
  const controlSubledger = (input.controlSubledger ?? "") as ControlSubledger;

  if (!VALID_CODE_RE.test(code)) {
    throw new GlDomainError("Account code must be 2–24 alphanumeric, dot, dash, or underscore characters", 400, "coa_invalid_code");
  }
  if (name.length < 2 || name.length > 140) {
    throw new GlDomainError("Account name must be 2–140 characters", 400, "coa_invalid_name");
  }
  if (!VALID_SUB_TYPE_RE.test(subType)) {
    throw new GlDomainError("Account subType is invalid", 400, "coa_invalid_sub_type");
  }
  if (!["vendor", "platform", "both"].includes(entityScope)) {
    throw new GlDomainError("Account entityScope must be vendor, platform, or both", 400, "coa_invalid_scope");
  }
  if (!ALLOWED_CONTROL_SUBLEDGERS.has(controlSubledger)) {
    throw new GlDomainError("Control subledger type is invalid", 400, "coa_invalid_control_subledger");
  }
  if (!parentCode) {
    throw new GlDomainError("Custom Chart of Accounts entries must specify an active group parentCode", 400, "coa_parent_required");
  }

  const [existing, parent] = await Promise.all([
    input.db.prepare(`${COA_SELECT} WHERE lower(code) = lower(?)`).bind(code).first<ChartOfAccountRow>(),
    getChartOfAccountByCode(input.db, parentCode),
  ]);
  if (existing) {
    throw new GlDomainError(`Chart of Accounts code '${code}' already exists`, 409, "coa_duplicate_code");
  }
  if (!parent) {
    throw new GlDomainError(`Parent account '${parentCode}' was not found`, 404, "coa_parent_not_found");
  }
  if (parent.isGroup !== 1) {
    throw new GlDomainError(`Parent account '${parentCode}' must be a group account`, 409, "coa_parent_not_group");
  }
  if (parent.active !== 1) {
    throw new GlDomainError(`Parent account '${parentCode}' is inactive`, 409, "coa_parent_inactive");
  }
  if (parent.entityScope !== "both" && parent.entityScope !== entityScope) {
    throw new GlDomainError(
      `Account entityScope '${entityScope}' conflicts with parent scope '${parent.entityScope}'`,
      409,
      "coa_scope_conflict",
    );
  }

  const normalBalance: NormalBalance = input.normalBalance ?? parent.normalBalance;
  if (!["debit", "credit"].includes(normalBalance)) {
    throw new GlDomainError("Normal balance must be debit or credit", 400, "coa_invalid_normal_balance");
  }

  try {
    const insertResult = await input.db.prepare(`
      INSERT INTO chart_of_accounts (
        code, parent_id, name, account_type, sub_type, normal_balance,
        entity_scope, is_group, control_subledger, active, system_locked
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, 1, 0)
    `).bind(
      code,
      parent.id,
      name,
      parent.accountType,
      subType,
      normalBalance,
      entityScope,
      controlSubledger,
    ).run();

    const createdId = Number(insertResult.meta?.last_row_id ?? 0);
    const created = createdId > 0
      ? await getChartOfAccountById(input.db, createdId)
      : await getChartOfAccountByCode(input.db, code);
    if (!created) {
      throw new GlDomainError("Created account could not be loaded", 500, "coa_create_failed");
    }

    await prepareAccountingAuditStatement(input.db, {
      entityScope: "platform",
      vendorId: null,
      actorProfileId: input.actorProfileId,
      action: "coa.created",
      targetTable: "chart_of_accounts",
      targetId: created.id,
      before: {},
      after: created,
      reason: `Created custom account ${created.code} under ${parent.code}`,
      requestId: input.requestId,
    }).run();

    return created;
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      throw new GlDomainError(`Chart of Accounts code '${code}' already exists`, 409, "coa_duplicate_code");
    }
    throw error;
  }
}

export async function setChartOfAccountStatus(input: {
  db: D1Database;
  actorProfileId: number;
  accountId: number;
  active: boolean;
  reason: string;
  requestId?: string;
}): Promise<ChartOfAccountRow> {
  if (!Number.isInteger(input.accountId) || input.accountId < 1) {
    throw new GlDomainError("Chart of Accounts identifier is invalid", 400, "coa_invalid_id");
  }
  const reason = String(input.reason ?? "").trim();
  if (reason.length < 3) {
    throw new GlDomainError("Account status change requires a reason (minimum 3 characters)", 400, "coa_reason_required");
  }

  const existing = await getChartOfAccountById(input.db, input.accountId);
  if (!existing) {
    throw new GlDomainError("Chart of Accounts entry was not found", 404, "coa_not_found");
  }
  const targetActive = input.active ? 1 : 0;
  if (existing.active === targetActive) {
    throw new GlDomainError(`Account ${existing.code} is already ${input.active ? "active" : "inactive"}`, 409, "coa_status_unchanged");
  }
  if (existing.systemLocked === 1) {
    throw new GlDomainError(
      `System-critical Chart of Accounts entry '${existing.code}' cannot be deactivated`,
      409,
      "coa_system_locked",
    );
  }
  if (targetActive === 0) {
    const [childGroup, draftLines] = await Promise.all([
      input.db.prepare("SELECT COUNT(*) AS count FROM chart_of_accounts WHERE parent_id = ? AND active = 1")
        .bind(existing.id)
        .first<{ count: number }>(),
      input.db.prepare(`
        SELECT COUNT(*) AS count
        FROM journal_entry_lines l
        JOIN journal_entries je ON je.id = l.journal_entry_id
        WHERE l.account_id = ? AND je.status = 'draft'
      `).bind(existing.id).first<{ count: number }>(),
    ]);
    if (Number(childGroup?.count ?? 0) > 0) {
      throw new GlDomainError("Cannot deactivate a group account with active child accounts", 409, "coa_has_active_children");
    }
    if (Number(draftLines?.count ?? 0) > 0) {
      throw new GlDomainError("Cannot deactivate an account referenced by pending draft journal entries", 409, "coa_in_use_draft");
    }
  }

  await input.db.batch([
    input.db.prepare("UPDATE chart_of_accounts SET active = ? WHERE id = ?").bind(targetActive, existing.id),
    prepareAccountingAuditStatement(input.db, {
      entityScope: "platform",
      vendorId: null,
      actorProfileId: input.actorProfileId,
      action: input.active ? "coa.activated" : "coa.deactivated",
      targetTable: "chart_of_accounts",
      targetId: existing.id,
      before: { code: existing.code, active: existing.active },
      after: { code: existing.code, active: targetActive },
      reason,
      requestId: input.requestId,
    }),
  ]);

  const updated = await getChartOfAccountById(input.db, existing.id);
  if (!updated) throw new GlDomainError("Updated account could not be loaded", 500, "coa_update_failed");
  return updated;
}

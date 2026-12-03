import type { DbClient, DbTransaction } from "../db/client.ts";
import { appendAuditEventInTransaction, prepareAuditEventStatement } from "./audit.ts";
import {
  assertNoLegacyDualPosting,
  resolvePlatformAccountingMode,
  resolveVendorAccountingMode,
} from "./gl-cutover.ts";
import { GlDomainError, isPgDb, runInOptionalPgTransaction } from "./gl-shared.ts";
import { allocateEntityId } from "./sequence.ts";

export type AdminExpenseDb = D1Database | DbClient | DbTransaction;

export function expenseCreditAccountForPaymentMode(paymentMode: string): "CASH_ON_HAND" | "BANK_CLEARING" | "CASH_BANK" {
  const normalized = paymentMode.trim().toLowerCase();
  if (normalized === "cash") return "CASH_ON_HAND";
  if (
    ["upi", "card", "bank", "bank_transfer", "bank transfer", "cheque", "netbanking"].includes(normalized)
    || normalized.includes("bank")
    || normalized.includes("card")
    || normalized.includes("upi")
  ) {
    return "BANK_CLEARING";
  }
  return "CASH_BANK";
}

export type PostAdminExpenseInput = {
  db: AdminExpenseDb;
  vendorId: number | null;
  purpose: string;
  expenseHead: string;
  amountPaise: number;
  expenseDate: string;
  paymentMode: string;
  referenceNumber: string;
  actorProfileId: number;
  requestId?: string;
};

export async function postAdminExpense(input: PostAdminExpenseInput) {
  const accountingMode = input.vendorId !== null
    ? await resolveVendorAccountingMode(input.db, input.vendorId, input.expenseDate)
    : await resolvePlatformAccountingMode(input.db, input.expenseDate);
  if (accountingMode.mode === "gl") {
    throw new GlDomainError(
      "Admin expense GL posting is blocked until CA-approved expense CoA mappings and accrual/ITC rules are configured (CUT-OD-09); legacy ledger_entries posting is disallowed while GL is active",
      409,
      "admin_expense_gl_blocked",
    );
  }
  assertNoLegacyDualPosting(accountingMode.mode, "legacy", "admin expense");

  const creditAccount = expenseCreditAccountForPaymentMode(input.paymentMode);

  if (isPgDb(input.db)) {
    return runInOptionalPgTransaction(input.db, async (tx) => {
      const inserted = await tx.queryOne<{ id: number }>(
        `
          INSERT INTO expenses (
            vendor_id, purpose, expense_head, amount_paise, expense_date,
            payment_mode, reference_number, created_by_profile_id
          )
          VALUES ($1, $2, $3, $4, $5::date, $6, $7, $8)
          RETURNING id
        `,
        [
          input.vendorId,
          input.purpose,
          input.expenseHead,
          input.amountPaise,
          input.expenseDate,
          input.paymentMode,
          input.referenceNumber,
          input.actorProfileId,
        ],
      );
      const expenseId = Number(inserted?.id ?? 0);
      if (!Number.isInteger(expenseId) || expenseId < 1) {
        throw new Error("Expense identifier could not be allocated");
      }

      await tx.execute(
        `
          INSERT INTO ledger_entries (
            vendor_id, account_code, entry_date, description, debit_paise, credit_paise,
            reference_type, reference_id, created_by_profile_id
          )
          VALUES ($1, 'EXPENSE', $2::date, $3, $4, 0, 'expense', $5, $6)
        `,
        [input.vendorId, input.expenseDate, input.purpose, input.amountPaise, expenseId, input.actorProfileId],
      );
      await tx.execute(
        `
          INSERT INTO ledger_entries (
            vendor_id, account_code, entry_date, description, debit_paise, credit_paise,
            reference_type, reference_id, created_by_profile_id
          )
          VALUES ($1, $2, $3::date, $4, 0, $5, 'expense', $6, $7)
        `,
        [input.vendorId, creditAccount, input.expenseDate, input.purpose, input.amountPaise, expenseId, input.actorProfileId],
      );

      await appendAuditEventInTransaction(tx, {
        vendorId: input.vendorId,
        actorProfileId: input.actorProfileId,
        action: "expense.created",
        entityType: "expense",
        entityId: expenseId,
        after: {
          purpose: input.purpose,
          expenseHead: input.expenseHead,
          amountPaise: input.amountPaise,
          expenseDate: input.expenseDate,
          paymentMode: input.paymentMode,
        },
        requestId: input.requestId ?? "",
      });

      return { expenseId, creditAccount };
    });
  }

  const expenseId = await allocateEntityId(input.db, "expenses");
  if (!Number.isInteger(expenseId) || expenseId < 1) throw new Error("Expense identifier could not be allocated");
  const audit = await prepareAuditEventStatement({
    vendorId: input.vendorId,
    actorProfileId: input.actorProfileId,
    action: "expense.created",
    entityType: "expense",
    entityId: expenseId,
    after: {
      purpose: input.purpose,
      expenseHead: input.expenseHead,
      amountPaise: input.amountPaise,
      expenseDate: input.expenseDate,
      paymentMode: input.paymentMode,
    },
    requestId: input.requestId ?? "",
  }, input.db);
  const results = await input.db.batch([
    input.db.prepare(`INSERT INTO expenses
      (id,vendor_id,purpose,expense_head,amount_paise,expense_date,payment_mode,reference_number,created_by_profile_id)
      VALUES (?,?,?,?,?,?,?,?,?)`).bind(expenseId, input.vendorId, input.purpose, input.expenseHead,
      input.amountPaise, input.expenseDate, input.paymentMode, input.referenceNumber, input.actorProfileId),
    input.db.prepare(`INSERT INTO ledger_entries
      (vendor_id,account_code,entry_date,description,debit_paise,credit_paise,reference_type,reference_id,created_by_profile_id)
      VALUES (?,'EXPENSE',?,?,?,0,'expense',?,?)`).bind(input.vendorId, input.expenseDate,
      input.purpose, input.amountPaise, expenseId, input.actorProfileId),
    input.db.prepare(`INSERT INTO ledger_entries
      (vendor_id,account_code,entry_date,description,debit_paise,credit_paise,reference_type,reference_id,created_by_profile_id)
      VALUES (?,?,?,?,0,?,'expense',?,?)`).bind(input.vendorId, creditAccount, input.expenseDate,
      input.purpose, input.amountPaise, expenseId, input.actorProfileId),
    audit,
  ]);
  if (results.some((result) => Number(result.meta.changes ?? 0) !== 1)) {
    throw new Error("Expense accounting batch did not persist all evidence");
  }
  return { expenseId, creditAccount };
}

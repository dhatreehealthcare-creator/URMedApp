import type { DbClient, DbTransaction } from "../db/client.ts";
import { UnsupportedD1TransactionError } from "../db/pg-errors.ts";
import { appendAuditEventInTransaction, prepareAuditEventStatement } from "./audit.ts";

export class BankAccountReviewError extends Error {
  readonly status: number;

  constructor(message: string, status = 409) {
    super(message);
    this.name = "BankAccountReviewError";
    this.status = status;
  }
}

export type BankAccountReviewDb = D1Database | DbClient | DbTransaction;

function isDbQueryable(db: BankAccountReviewDb): db is DbClient | DbTransaction {
  return Boolean(db && typeof db === "object" && "engine" in db && typeof db.query === "function");
}

function isPgQueryable(db: BankAccountReviewDb): db is DbClient | DbTransaction {
  return isDbQueryable(db) && db.engine === "postgres";
}

function assertD1Database(db: BankAccountReviewDb): D1Database {
  if (isDbQueryable(db)) {
    throw new UnsupportedD1TransactionError(
      "D1 DbClient wrapper does not support D1 batch transactions; pass D1Database or a PostgreSQL DbClient.",
    );
  }
  return db;
}

async function runInOptionalPgTransaction<T>(
  db: DbClient | DbTransaction,
  fn: (tx: DbTransaction) => Promise<T>,
): Promise<T> {
  if ("isTransaction" in db && db.isTransaction === true) {
    return fn(db);
  }
  return (db as DbClient).transaction(fn);
}

async function reviewPgVendorBankAccountInTransaction(
  tx: DbTransaction,
  input: {
    id: number;
    decision: "verified" | "rejected";
    reason: string;
    actorProfileId: number;
    requestId?: string;
  },
) {
  const current = await tx.queryOne<{
    id: number;
    vendorId: number;
    bankName: string;
    accountName: string;
    accountLast4: string;
    ifscCode: string;
    verificationStatus: string;
    active: boolean;
  }>(
    `SELECT id, vendor_id AS "vendorId", bank_name AS "bankName",
       account_name AS "accountName", account_last4 AS "accountLast4",
       ifsc_code AS "ifscCode", verification_status AS "verificationStatus", active
     FROM vendor_bank_accounts
     WHERE id = $1
     FOR UPDATE`,
    [input.id],
  );
  if (!current || !current.active) {
    throw new BankAccountReviewError("Active bank account was not found", 404);
  }
  if (current.verificationStatus !== "pending") {
    if (current.verificationStatus === input.decision) {
      return { vendorId: current.vendorId, duplicate: true as const };
    }
    throw new BankAccountReviewError("This bank account was already reviewed. Refresh before making another decision.");
  }

  const updateRes = await tx.execute(
    `UPDATE vendor_bank_accounts
     SET verification_status = $1, updated_at = NOW()
     WHERE id = $2 AND vendor_id = $3 AND active = TRUE AND verification_status = 'pending'`,
    [input.decision, input.id, current.vendorId],
  );
  if (updateRes.rowCount !== 1) {
    const raced = await tx.queryOne<{ verificationStatus: string; active: boolean }>(
      `SELECT verification_status AS "verificationStatus", active
       FROM vendor_bank_accounts WHERE id = $1 LIMIT 1`,
      [input.id],
    );
    if (raced?.active && raced.verificationStatus === input.decision) {
      return { vendorId: current.vendorId, duplicate: true as const };
    }
    throw new BankAccountReviewError("This bank account changed during review. Refresh before retrying.");
  }

  await appendAuditEventInTransaction(tx, {
    vendorId: current.vendorId,
    actorProfileId: input.actorProfileId,
    action: `admin.vendor_bank_account.${input.decision}`,
    entityType: "vendor_bank_account",
    entityId: input.id,
    before: { verificationStatus: current.verificationStatus },
    after: {
      decision: input.decision,
      bankName: current.bankName,
      accountName: current.accountName,
      accountLast4: current.accountLast4,
      ifscCode: current.ifscCode,
    },
    reason: input.reason,
    requestId: input.requestId ?? "",
  });

  return { vendorId: current.vendorId, duplicate: false as const };
}

export async function reviewVendorBankAccount(input: {
  db: BankAccountReviewDb;
  id: number;
  decision: "verified" | "rejected";
  reason: string;
  actorProfileId: number;
  requestId?: string;
}) {
  if (isPgQueryable(input.db)) {
    return runInOptionalPgTransaction(input.db, (tx) =>
      reviewPgVendorBankAccountInTransaction(tx, input),
    );
  }

  const db = assertD1Database(input.db);
  const current = await db.prepare(`SELECT id,vendor_id AS vendorId,bank_name AS bankName,
    account_name AS accountName,account_last4 AS accountLast4,ifsc_code AS ifscCode,
    verification_status AS verificationStatus,active FROM vendor_bank_accounts WHERE id=? LIMIT 1`)
    .bind(input.id).first<{ id: number; vendorId: number; bankName: string; accountName: string;
      accountLast4: string; ifscCode: string; verificationStatus: string; active: number }>();
  if (!current || !current.active) throw new BankAccountReviewError("Active bank account was not found", 404);
  if (current.verificationStatus !== "pending") {
    if (current.verificationStatus === input.decision) return { vendorId: current.vendorId, duplicate: true as const };
    throw new BankAccountReviewError("This bank account was already reviewed. Refresh before making another decision.");
  }

  const audit = await prepareAuditEventStatement({
    vendorId: current.vendorId,
    actorProfileId: input.actorProfileId,
    action: `admin.vendor_bank_account.${input.decision}`,
    entityType: "vendor_bank_account",
    entityId: input.id,
    before: { verificationStatus: current.verificationStatus },
    after: {
      decision: input.decision,
      bankName: current.bankName,
      accountName: current.accountName,
      accountLast4: current.accountLast4,
      ifscCode: current.ifscCode,
    },
    reason: input.reason,
    requestId: input.requestId ?? "",
  }, db, { whenPreviousStatementChanged: true });

  const results = await db.batch([
    db.prepare(`UPDATE vendor_bank_accounts SET verification_status=?,updated_at=CURRENT_TIMESTAMP
      WHERE id=? AND vendor_id=? AND active=1 AND verification_status='pending'`)
      .bind(input.decision, input.id, current.vendorId),
    audit,
  ]);
  if (Number(results[0]?.meta.changes ?? 0) !== 1) {
    const raced = await db.prepare(`SELECT verification_status AS verificationStatus,active
      FROM vendor_bank_accounts WHERE id=? LIMIT 1`).bind(input.id)
      .first<{ verificationStatus: string; active: number }>();
    if (raced?.active && raced.verificationStatus === input.decision) {
      return { vendorId: current.vendorId, duplicate: true as const };
    }
    throw new BankAccountReviewError("This bank account changed during review. Refresh before retrying.");
  }
  if (Number(results[1]?.meta.changes ?? 0) !== 1) throw new Error("Bank review evidence did not persist atomically");
  return { vendorId: current.vendorId, duplicate: false as const };
}

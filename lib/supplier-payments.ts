import type { DbClient, DbTransaction } from "../db/client.ts";
import { appendAuditEventInTransaction, prepareAuditEventStatement } from "./audit.ts";
import { istDateString } from "./date-controls.ts";
import { resolveVendorAccountingMode } from "./gl-cutover.ts";
import { mapPostingDbError } from "./gl-posting.ts";
import { GlDomainError, isUniqueConstraintError } from "./gl-shared.ts";
import { prepareSupplierPaymentGlStatements } from "./procurement-gl.ts";
import { allocateEntityId } from "./sequence.ts";
import { sha256Hex } from "./signatures.ts";

export type SupplierPaymentDb = D1Database | DbClient | DbTransaction;

function isPgSupplierPaymentDb(db: SupplierPaymentDb): db is DbClient | DbTransaction {
  return Boolean(db && typeof db === "object" && "engine" in db && db.engine === "postgres");
}

function isPgTransaction(db: DbClient | DbTransaction): db is DbTransaction {
  return "isTransaction" in db && db.isTransaction === true;
}

async function runInOptionalPgTransaction<T>(
  db: DbClient | DbTransaction,
  fn: (tx: DbTransaction) => Promise<T>,
): Promise<T> {
  if (isPgTransaction(db)) {
    return fn(db);
  }
  return db.transaction(fn);
}

async function runInOptionalPgReadOnly<T>(
  db: DbClient | DbTransaction,
  fn: (tx: DbTransaction) => Promise<T>,
): Promise<T> {
  if (isPgTransaction(db)) {
    return fn(db);
  }
  return db.transaction(fn, { isolationLevel: "repeatable_read", readOnly: true });
}

export const SUPPLIER_PAYMENT_MODES = ["bank_transfer", "upi", "cash", "cheque", "card"] as const;
export type SupplierPaymentMode = typeof SUPPLIER_PAYMENT_MODES[number];

export class SupplierPaymentError extends Error {
  readonly status: number;

  constructor(message: string, status = 409) {
    super(message);
    this.name = "SupplierPaymentError";
    this.status = status;
  }
}

export function supplierPaymentCreditAccount(paymentMode: SupplierPaymentMode): "CASH_ON_HAND" | "BANK_CLEARING" {
  return paymentMode === "cash" ? "CASH_ON_HAND" : "BANK_CLEARING";
}

function receivedPurchaseLiabilitySql(poAlias: string): string {
  return `MIN(
    ${poAlias}.total_paise,
    CASE
      WHEN EXISTS (
        SELECT 1 FROM purchase_receipts pr
        WHERE pr.purchase_order_id = ${poAlias}.id AND pr.vendor_id = ${poAlias}.vendor_id
      ) THEN COALESCE((
        SELECT SUM(CASE
          WHEN pr.total_paise > 0 THEN pr.total_paise
          ELSE COALESCE((
            SELECT SUM(pri.line_total_paise)
            FROM purchase_receipt_items pri
            WHERE pri.purchase_receipt_id = pr.id
          ), 0)
        END)
        FROM purchase_receipts pr
        WHERE pr.purchase_order_id = ${poAlias}.id AND pr.vendor_id = ${poAlias}.vendor_id
      ), 0)
      WHEN ${poAlias}.status IN ('received', 'posted') THEN ${poAlias}.total_paise
      ELSE 0
    END
  )`;
}

export type SupplierPayablePurchaseRow = {
  purchaseOrderId: number;
  purchaseNumber: string;
  invoiceNumber: string;
  invoiceDate: string;
  status: string;
  totalPaise: number;
  receivedPaise: number;
  returnedPaise: number;
  paidPaise: number;
  outstandingPaise: number;
  paymentStatus: string;
};

export type SupplierPaymentRow = {
  id: number;
  paymentNumber: string;
  purchaseOrderId: number;
  purchaseNumber: string;
  invoiceNumber: string;
  amountPaise: number;
  paymentMode: SupplierPaymentMode;
  referenceNumber: string;
  paymentDate: string;
  notes: string;
  status: string;
  createdAt: string;
};

type ParsedSupplierPaymentDraft = {
  purchaseOrderId: number;
  amountPaise: number;
  paymentMode: SupplierPaymentMode;
  referenceNumber: string;
  paymentDate: string;
  notes: string;
  idempotencyKey: string;
};

function parseIsoDate(value: string, todayIst: string) {
  const normalized = value.trim() || todayIst;
  const parsed = new Date(`${normalized}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized) || Number.isNaN(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== normalized) {
    throw new SupplierPaymentError("Payment date must use YYYY-MM-DD", 400);
  }
  if (normalized > todayIst) {
    throw new SupplierPaymentError("Payment date cannot be in the future", 400);
  }
  return normalized;
}

export function parseSupplierPaymentDraft(body: unknown, todayIso?: string): ParsedSupplierPaymentDraft {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new SupplierPaymentError("Supplier payment payload is invalid", 400);
  }
  const raw = body as Record<string, unknown>;
  const purchaseOrderId = Number(raw.purchaseOrderId);
  const amountPaise = raw.amountPaise !== undefined
    ? Number(raw.amountPaise)
    : Math.round(Number(raw.amountRupees) * 100);
  const paymentMode = String(raw.paymentMode ?? "").trim().toLowerCase() as SupplierPaymentMode;
  const referenceNumber = String(raw.referenceNumber ?? "").trim().slice(0, 100);
  const notes = String(raw.notes ?? "").trim().slice(0, 300);
  const key = String(raw.idempotencyKey ?? "").trim();
  const todayIst = todayIso ?? istDateString();
  const paymentDate = parseIsoDate(String(raw.paymentDate ?? ""), todayIst);

  if (!Number.isInteger(purchaseOrderId) || purchaseOrderId < 1) {
    throw new SupplierPaymentError("Select a received purchase invoice to settle", 400);
  }
  if (!Number.isSafeInteger(amountPaise) || amountPaise < 1 || amountPaise > 1_000_000_000) {
    throw new SupplierPaymentError("Payment amount must be a positive paise integer", 400);
  }
  if (!SUPPLIER_PAYMENT_MODES.includes(paymentMode)) {
    throw new SupplierPaymentError("Payment mode is invalid", 400);
  }
  if (paymentMode !== "cash" && referenceNumber.length < 2) {
    throw new SupplierPaymentError("Reference number or UTR is required for non-cash supplier payments", 400);
  }
  if (key.length < 8 || key.length > 100 || !/^[A-Za-z0-9._:-]+$/.test(key)) {
    throw new SupplierPaymentError("A valid idempotency key is required", 400);
  }

  return {
    purchaseOrderId,
    amountPaise,
    paymentMode,
    referenceNumber,
    paymentDate,
    notes,
    idempotencyKey: key,
  };
}

async function paymentRequestFingerprint(supplierId: number, draft: ParsedSupplierPaymentDraft) {
  return sha256Hex(JSON.stringify({
    supplierId,
    purchaseOrderId: draft.purchaseOrderId,
    amountPaise: draft.amountPaise,
    paymentMode: draft.paymentMode,
    referenceNumber: draft.referenceNumber,
    paymentDate: draft.paymentDate,
    notes: draft.notes,
  }));
}

function receivedPurchaseLiabilityPgSql(poAlias: string): string {
  return `LEAST(
    ${poAlias}.total_paise,
    CASE
      WHEN EXISTS (
        SELECT 1 FROM purchase_receipts pr
        WHERE pr.purchase_order_id = ${poAlias}.id AND pr.vendor_id = ${poAlias}.vendor_id
      ) THEN COALESCE((
        SELECT SUM(CASE
          WHEN pr.total_paise > 0 THEN pr.total_paise
          ELSE COALESCE((
            SELECT SUM(pri.line_total_paise)
            FROM purchase_receipt_items pri
            WHERE pri.purchase_receipt_id = pr.id
          ), 0)
        END)
        FROM purchase_receipts pr
        WHERE pr.purchase_order_id = ${poAlias}.id AND pr.vendor_id = ${poAlias}.vendor_id
      ), 0)
      WHEN ${poAlias}.status IN ('received', 'posted') THEN ${poAlias}.total_paise
      ELSE 0
    END
  )::bigint`;
}

async function findExistingSupplierPaymentPg(db: DbClient | DbTransaction, vendorId: number, key: string) {
  return db.queryOne<SupplierPaymentRow & { supplierId: number; requestFingerprint: string }>(
    `
      SELECT
        sp.id,
        sp.payment_number AS "paymentNumber",
        sp.supplier_id AS "supplierId",
        sp.purchase_order_id AS "purchaseOrderId",
        po.purchase_number AS "purchaseNumber",
        po.invoice_number AS "invoiceNumber",
        sp.amount_paise AS "amountPaise",
        sp.payment_mode AS "paymentMode",
        sp.reference_number AS "referenceNumber",
        sp.payment_date AS "paymentDate",
        sp.notes,
        sp.status,
        sp.request_fingerprint AS "requestFingerprint",
        sp.created_at AS "createdAt"
      FROM supplier_payments sp
      JOIN purchase_orders po ON po.id = sp.purchase_order_id
      WHERE sp.vendor_id = $1 AND sp.idempotency_key = $2
      LIMIT 1
    `,
    [vendorId, key],
  );
}

async function findExistingSupplierPayment(db: D1Database, vendorId: number, key: string) {
  return db.prepare(`
    SELECT sp.id, sp.payment_number AS paymentNumber, sp.supplier_id AS supplierId,
      sp.purchase_order_id AS purchaseOrderId, po.purchase_number AS purchaseNumber,
      po.invoice_number AS invoiceNumber, sp.amount_paise AS amountPaise,
      sp.payment_mode AS paymentMode, sp.reference_number AS referenceNumber,
      sp.payment_date AS paymentDate, sp.notes, sp.status, sp.request_fingerprint AS requestFingerprint,
      sp.created_at AS createdAt
    FROM supplier_payments sp
    JOIN purchase_orders po ON po.id = sp.purchase_order_id
    WHERE sp.vendor_id = ? AND sp.idempotency_key = ?
    LIMIT 1
  `).bind(vendorId, key).first<SupplierPaymentRow & { supplierId: number; requestFingerprint: string }>();
}

export async function listSupplierPayments(db: SupplierPaymentDb, vendorId: number, supplierId: number) {
  if (isPgSupplierPaymentDb(db)) {
    return runInOptionalPgReadOnly(db, async (tx) => {
      const receivedSql = receivedPurchaseLiabilityPgSql("po");
      const [supplier, payables, payments] = await Promise.all([
        tx.queryOne<{ id: number; businessName: string }>(
          `SELECT id, business_name AS "businessName" FROM suppliers WHERE id = $1 AND vendor_id = $2 LIMIT 1`,
          [supplierId, vendorId],
        ),
        tx.query<SupplierPayablePurchaseRow>(
          `
            SELECT
              po.id AS "purchaseOrderId",
              po.purchase_number AS "purchaseNumber",
              po.invoice_number AS "invoiceNumber",
              po.invoice_date AS "invoiceDate",
              CASE WHEN po.status = 'posted' THEN 'received' ELSE po.status END AS status,
              po.total_paise AS "totalPaise",
              ${receivedSql} AS "receivedPaise",
              COALESCE((
                SELECT SUM(sr.total_paise) FROM supplier_returns sr
                WHERE sr.purchase_order_id = po.id AND sr.vendor_id = po.vendor_id AND sr.status = 'completed'
              ), 0)::bigint AS "returnedPaise",
              COALESCE((
                SELECT SUM(sp.amount_paise) FROM supplier_payments sp
                WHERE sp.purchase_order_id = po.id AND sp.vendor_id = po.vendor_id AND sp.status = 'completed'
              ), 0)::bigint AS "paidPaise",
              GREATEST(0, ${receivedSql}
                - COALESCE((
                  SELECT SUM(sr.total_paise) FROM supplier_returns sr
                  WHERE sr.purchase_order_id = po.id AND sr.vendor_id = po.vendor_id AND sr.status = 'completed'
                ), 0)
                - COALESCE((
                  SELECT SUM(sp.amount_paise) FROM supplier_payments sp
                  WHERE sp.purchase_order_id = po.id AND sp.vendor_id = po.vendor_id AND sp.status = 'completed'
                ), 0)
              )::bigint AS "outstandingPaise",
              po.payment_status AS "paymentStatus"
            FROM purchase_orders po
            WHERE po.vendor_id = $1 AND po.supplier_id = $2
              AND po.status IN ('partially_received', 'received', 'posted')
            ORDER BY po.invoice_date DESC, po.id DESC
            LIMIT 100
          `,
          [vendorId, supplierId],
        ),
        tx.query<SupplierPaymentRow>(
          `
            SELECT
              sp.id,
              sp.payment_number AS "paymentNumber",
              sp.purchase_order_id AS "purchaseOrderId",
              po.purchase_number AS "purchaseNumber",
              po.invoice_number AS "invoiceNumber",
              sp.amount_paise AS "amountPaise",
              sp.payment_mode AS "paymentMode",
              sp.reference_number AS "referenceNumber",
              sp.payment_date AS "paymentDate",
              sp.notes,
              sp.status,
              sp.created_at AS "createdAt"
            FROM supplier_payments sp
            JOIN purchase_orders po ON po.id = sp.purchase_order_id
            WHERE sp.vendor_id = $1 AND sp.supplier_id = $2
            ORDER BY sp.payment_date DESC, sp.id DESC
            LIMIT 100
          `,
          [vendorId, supplierId],
        ),
      ]);
      if (!supplier) {
        throw new SupplierPaymentError("Supplier not found", 404);
      }
      return {
        supplier,
        payables: payables.rows,
        payments: payments.rows,
      };
    });
  }

  const d1 = db;
  const receivedSql = receivedPurchaseLiabilitySql("po");
  const [supplier, payables, payments] = await Promise.all([
    d1.prepare(`SELECT id, business_name AS businessName FROM suppliers WHERE id = ? AND vendor_id = ? LIMIT 1`)
      .bind(supplierId, vendorId).first<{ id: number; businessName: string }>(),
    d1.prepare(`
      SELECT po.id AS purchaseOrderId, po.purchase_number AS purchaseNumber,
        po.invoice_number AS invoiceNumber, po.invoice_date AS invoiceDate,
        CASE WHEN po.status = 'posted' THEN 'received' ELSE po.status END AS status,
        po.total_paise AS totalPaise,
        ${receivedSql} AS receivedPaise,
        COALESCE((SELECT SUM(sr.total_paise) FROM supplier_returns sr
          WHERE sr.purchase_order_id = po.id AND sr.vendor_id = po.vendor_id AND sr.status = 'completed'), 0) AS returnedPaise,
        COALESCE((SELECT SUM(sp.amount_paise) FROM supplier_payments sp
          WHERE sp.purchase_order_id = po.id AND sp.vendor_id = po.vendor_id AND sp.status = 'completed'), 0) AS paidPaise,
        MAX(0, ${receivedSql}
          - COALESCE((SELECT SUM(sr.total_paise) FROM supplier_returns sr
            WHERE sr.purchase_order_id = po.id AND sr.vendor_id = po.vendor_id AND sr.status = 'completed'), 0)
          - COALESCE((SELECT SUM(sp.amount_paise) FROM supplier_payments sp
            WHERE sp.purchase_order_id = po.id AND sp.vendor_id = po.vendor_id AND sp.status = 'completed'), 0)
        ) AS outstandingPaise,
        po.payment_status AS paymentStatus
      FROM purchase_orders po
      WHERE po.vendor_id = ? AND po.supplier_id = ?
        AND po.status IN ('partially_received', 'received', 'posted')
      ORDER BY date(po.invoice_date) DESC, po.id DESC
      LIMIT 100
    `).bind(vendorId, supplierId).all<SupplierPayablePurchaseRow>(),
    d1.prepare(`
      SELECT sp.id, sp.payment_number AS paymentNumber, sp.purchase_order_id AS purchaseOrderId,
        po.purchase_number AS purchaseNumber, po.invoice_number AS invoiceNumber,
        sp.amount_paise AS amountPaise, sp.payment_mode AS paymentMode,
        sp.reference_number AS referenceNumber, sp.payment_date AS paymentDate,
        sp.notes, sp.status, sp.created_at AS createdAt
      FROM supplier_payments sp
      JOIN purchase_orders po ON po.id = sp.purchase_order_id
      WHERE sp.vendor_id = ? AND sp.supplier_id = ?
      ORDER BY sp.payment_date DESC, sp.id DESC
      LIMIT 100
    `).bind(vendorId, supplierId).all<SupplierPaymentRow>(),
  ]);

  if (!supplier) {
    throw new SupplierPaymentError("Supplier not found", 404);
  }
  return {
    supplier,
    payables: payables.results,
    payments: payments.results,
  };
}

function replayExistingSupplierPayment(
  prior: SupplierPaymentRow & { supplierId: number; requestFingerprint: string },
  supplierId: number,
  fingerprint: string,
) {
  if (prior.supplierId !== supplierId || prior.requestFingerprint !== fingerprint) {
    throw new SupplierPaymentError("This idempotency key was already used for a different supplier payment", 409);
  }
  return { payment: prior, replayed: true as const };
}

async function recordSupplierPaymentPg(
  db: DbClient | DbTransaction,
  params: {
    vendorId: number;
    supplierId: number;
    actorProfileId: number;
    draft: ParsedSupplierPaymentDraft;
    fingerprint: string;
    requestId: string;
  },
) {
  const { vendorId, supplierId, actorProfileId, draft, fingerprint, requestId } = params;

  const prior = await findExistingSupplierPaymentPg(db, vendorId, draft.idempotencyKey);
  if (prior) {
    return replayExistingSupplierPayment(prior, supplierId, fingerprint);
  }

  const receivedSql = receivedPurchaseLiabilityPgSql("po");
  const receivedOrderSql = receivedPurchaseLiabilityPgSql("purchase_orders");

  try {
    return await runInOptionalPgTransaction(db, async (tx) => {
      const purchase = await tx.queryOne<{
        id: number;
        purchaseNumber: string;
        invoiceNumber: string;
        supplierId: number;
        status: string;
        totalPaise: number;
        receivedPaise: number;
        supplierName: string;
        returnedPaise: number;
        paidPaise: number;
      }>(
        `
          SELECT
            po.id,
            po.purchase_number AS "purchaseNumber",
            po.invoice_number AS "invoiceNumber",
            po.supplier_id AS "supplierId",
            po.status,
            po.total_paise AS "totalPaise",
            ${receivedSql} AS "receivedPaise",
            s.business_name AS "supplierName",
            COALESCE((
              SELECT SUM(sr.total_paise) FROM supplier_returns sr
              WHERE sr.purchase_order_id = po.id AND sr.vendor_id = po.vendor_id AND sr.status = 'completed'
            ), 0)::bigint AS "returnedPaise",
            COALESCE((
              SELECT SUM(sp.amount_paise) FROM supplier_payments sp
              WHERE sp.purchase_order_id = po.id AND sp.vendor_id = po.vendor_id AND sp.status = 'completed'
            ), 0)::bigint AS "paidPaise"
          FROM purchase_orders po
          JOIN suppliers s ON s.id = po.supplier_id
          WHERE po.id = $1 AND po.vendor_id = $2 AND po.supplier_id = $3
          FOR UPDATE OF po
        `,
        [draft.purchaseOrderId, vendorId, supplierId],
      );
      const priorInTx = await findExistingSupplierPaymentPg(tx, vendorId, draft.idempotencyKey);
      if (priorInTx) {
        return replayExistingSupplierPayment(priorInTx, supplierId, fingerprint);
      }
      if (!purchase) {
        throw new SupplierPaymentError("Purchase invoice not found for this supplier", 404);
      }
      if (!["partially_received", "received", "posted"].includes(purchase.status)) {
        throw new SupplierPaymentError("Payments can only be posted against received purchase invoices", 409);
      }

      const netPayablePaise = Math.max(0, Number(purchase.receivedPaise) - Number(purchase.returnedPaise));
      const outstandingPaise = Math.max(0, netPayablePaise - Number(purchase.paidPaise));
      if (outstandingPaise <= 0) {
        throw new SupplierPaymentError("This purchase invoice has no remaining received payable balance", 409);
      }
      if (draft.amountPaise > outstandingPaise) {
        throw new SupplierPaymentError("Payment amount exceeds the remaining received supplier payable balance", 409);
      }

      let accountingMode: Awaited<ReturnType<typeof resolveVendorAccountingMode>>;
      try {
        accountingMode = await resolveVendorAccountingMode(tx, vendorId, draft.paymentDate);
      } catch (error) {
        if (error instanceof GlDomainError) {
          throw new SupplierPaymentError(error.message, error.status);
        }
        throw error;
      }
      if (accountingMode.mode === "gl") {
        throw new SupplierPaymentError(
          "PostgreSQL GL supplier payment posting is deferred while gl_enabled=0",
          409,
        );
      }

      const paymentNumber = `PAY-${draft.paymentDate.replaceAll("-", "")}-${crypto.randomUUID().replaceAll("-", "").slice(0, 8).toUpperCase()}`;
      const creditAccount = supplierPaymentCreditAccount(draft.paymentMode);

      const insertedPayment = await tx.queryOne<{ id: number }>(
        `
          INSERT INTO supplier_payments (
            payment_number, vendor_id, supplier_id, purchase_order_id, idempotency_key,
            request_fingerprint, amount_paise, payment_mode, reference_number, payment_date, notes,
            status, created_by_profile_id
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::date, $11, 'completed', $12)
          RETURNING id
        `,
        [
          paymentNumber, vendorId, supplierId, purchase.id, draft.idempotencyKey,
          fingerprint, draft.amountPaise, draft.paymentMode, draft.referenceNumber, draft.paymentDate,
          draft.notes, actorProfileId,
        ],
      );
      if (!insertedPayment) {
        throw new Error("Completed supplier payment could not be inserted");
      }
      const paymentId = insertedPayment.id;

      await tx.execute(
        `
          UPDATE purchase_orders
          SET paid_paise = COALESCE((
                SELECT SUM(sp.amount_paise) FROM supplier_payments sp
                WHERE sp.purchase_order_id = purchase_orders.id
                  AND sp.vendor_id = purchase_orders.vendor_id
                  AND sp.status = 'completed'
              ), 0),
              payment_status = CASE
                WHEN status IN ('received', 'posted') AND COALESCE((
                  SELECT SUM(sp.amount_paise) FROM supplier_payments sp
                  WHERE sp.purchase_order_id = purchase_orders.id
                    AND sp.vendor_id = purchase_orders.vendor_id
                    AND sp.status = 'completed'
                ), 0) >= GREATEST(0, ${receivedOrderSql} - COALESCE((
                  SELECT SUM(sr.total_paise) FROM supplier_returns sr
                  WHERE sr.purchase_order_id = purchase_orders.id
                    AND sr.vendor_id = purchase_orders.vendor_id
                    AND sr.status = 'completed'
                ), 0)) THEN 'paid'
                WHEN COALESCE((
                  SELECT SUM(sp.amount_paise) FROM supplier_payments sp
                  WHERE sp.purchase_order_id = purchase_orders.id
                    AND sp.vendor_id = purchase_orders.vendor_id
                    AND sp.status = 'completed'
                ), 0) > 0 THEN 'partially_paid'
                ELSE 'unpaid'
              END
          WHERE id = $1 AND vendor_id = $2
        `,
        [purchase.id, vendorId],
      );

      await tx.execute(
        `
          INSERT INTO ledger_entries (
            vendor_id, account_code, entry_date, description, debit_paise, credit_paise,
            reference_type, reference_id, created_by_profile_id
          )
          VALUES ($1, 'ACCOUNTS_PAYABLE', $2::date, $3, $4, 0, 'supplier_payment', $5, $6)
        `,
        [
          vendorId, draft.paymentDate,
          `Supplier payment ${paymentNumber} · ${purchase.supplierName} (${purchase.invoiceNumber})`,
          draft.amountPaise, paymentId, actorProfileId,
        ],
      );
      await tx.execute(
        `
          INSERT INTO ledger_entries (
            vendor_id, account_code, entry_date, description, debit_paise, credit_paise,
            reference_type, reference_id, created_by_profile_id
          )
          VALUES ($1, $2, $3::date, $4, 0, $5, 'supplier_payment', $6, $7)
        `,
        [
          vendorId, creditAccount, draft.paymentDate,
          `Supplier settlement ${paymentNumber} (${draft.paymentMode})`,
          draft.amountPaise, paymentId, actorProfileId,
        ],
      );

      await appendAuditEventInTransaction(tx, {
        vendorId,
        actorProfileId,
        action: "supplier_payment.completed",
        entityType: "supplier_payment",
        entityId: paymentId,
        after: {
          paymentNumber,
          supplierId,
          purchaseOrderId: purchase.id,
          amountPaise: draft.amountPaise,
          paymentMode: draft.paymentMode,
          referenceNumber: draft.referenceNumber,
          paymentDate: draft.paymentDate,
          accountingMode: accountingMode.mode,
        },
        reason: draft.notes || `Payment against ${purchase.purchaseNumber}`,
        requestId,
      });

      const saved = await findExistingSupplierPaymentPg(tx, vendorId, draft.idempotencyKey);
      if (!saved) {
        throw new Error("Completed supplier payment could not be loaded");
      }
      return { payment: saved, replayed: false as const };
    });
  } catch (error) {
    if (error instanceof SupplierPaymentError) throw error;
    if (isUniqueConstraintError(error) && !isPgTransaction(db)) {
      const raced = await findExistingSupplierPaymentPg(db, vendorId, draft.idempotencyKey).catch(() => null);
      if (raced) {
        return replayExistingSupplierPayment(raced, supplierId, fingerprint);
      }
    }
    const message = error instanceof Error ? error.message : String(error ?? "");
    if (/supplier_payment_invalid/i.test(message)) {
      throw new SupplierPaymentError("Supplier payable balance changed while saving this payment. Refresh and retry.", 409);
    }
    try {
      mapPostingDbError(error);
    } catch (mapped) {
      if (mapped instanceof GlDomainError) {
        throw new SupplierPaymentError(mapped.message, mapped.status);
      }
      throw mapped;
    }
  }
}

export async function recordSupplierPayment(input: {
  db: SupplierPaymentDb;
  vendorId: number;
  supplierId: number;
  actorProfileId: number;
  body: unknown;
  todayIso?: string;
  requestId?: string;
}) {
  const { db, vendorId, supplierId, actorProfileId, requestId = "" } = input;
  const draft = parseSupplierPaymentDraft(input.body, input.todayIso);
  const fingerprint = await paymentRequestFingerprint(supplierId, draft);

  if (isPgSupplierPaymentDb(db)) {
    return recordSupplierPaymentPg(db, {
      vendorId,
      supplierId,
      actorProfileId,
      draft,
      fingerprint,
      requestId,
    });
  }

  const d1 = db;
  const prior = await findExistingSupplierPayment(d1, vendorId, draft.idempotencyKey);
  if (prior) {
    if (prior.supplierId !== supplierId || prior.requestFingerprint !== fingerprint) {
      throw new SupplierPaymentError("This idempotency key was already used for a different supplier payment", 409);
    }
    return { payment: prior, replayed: true as const };
  }

  const receivedSql = receivedPurchaseLiabilitySql("po");
  const purchase = await db.prepare(`
    SELECT po.id, po.purchase_number AS purchaseNumber, po.invoice_number AS invoiceNumber,
      po.supplier_id AS supplierId, po.status, po.total_paise AS totalPaise,
      ${receivedSql} AS receivedPaise,
      s.business_name AS supplierName,
      COALESCE((SELECT SUM(sr.total_paise) FROM supplier_returns sr
        WHERE sr.purchase_order_id = po.id AND sr.vendor_id = po.vendor_id AND sr.status = 'completed'), 0) AS returnedPaise,
      COALESCE((SELECT SUM(sp.amount_paise) FROM supplier_payments sp
        WHERE sp.purchase_order_id = po.id AND sp.vendor_id = po.vendor_id AND sp.status = 'completed'), 0) AS paidPaise
    FROM purchase_orders po
    JOIN suppliers s ON s.id = po.supplier_id
    WHERE po.id = ? AND po.vendor_id = ? AND po.supplier_id = ?
    LIMIT 1
  `).bind(draft.purchaseOrderId, vendorId, supplierId).first<{
    id: number;
    purchaseNumber: string;
    invoiceNumber: string;
    supplierId: number;
    status: string;
    totalPaise: number;
    receivedPaise: number;
    supplierName: string;
    returnedPaise: number;
    paidPaise: number;
  }>();
  if (!purchase) {
    throw new SupplierPaymentError("Purchase invoice not found for this supplier", 404);
  }
  if (!["partially_received", "received", "posted"].includes(purchase.status)) {
    throw new SupplierPaymentError("Payments can only be posted against received purchase invoices", 409);
  }

  const netPayablePaise = Math.max(0, Number(purchase.receivedPaise) - Number(purchase.returnedPaise));
  const outstandingPaise = Math.max(0, netPayablePaise - Number(purchase.paidPaise));
  if (outstandingPaise <= 0) {
    throw new SupplierPaymentError("This purchase invoice has no remaining received payable balance", 409);
  }
  if (draft.amountPaise > outstandingPaise) {
    throw new SupplierPaymentError("Payment amount exceeds the remaining received supplier payable balance", 409);
  }

  const paymentId = await allocateEntityId(db, "supplier_payments");
  if (!Number.isInteger(paymentId) || paymentId < 1) {
    throw new Error("Supplier payment identifier could not be allocated");
  }
  const paymentNumber = `PAY-${draft.paymentDate.replaceAll("-", "")}-${crypto.randomUUID().replaceAll("-", "").slice(0, 8).toUpperCase()}`;
  const creditAccount = supplierPaymentCreditAccount(draft.paymentMode);

  let accountingMode: Awaited<ReturnType<typeof resolveVendorAccountingMode>>;
  let glStatements: D1PreparedStatement[] = [];
  try {
    accountingMode = await resolveVendorAccountingMode(db, vendorId, draft.paymentDate);
    if (accountingMode.mode === "gl") {
      const preparedGl = await prepareSupplierPaymentGlStatements({
        db,
        vendorId,
        actorProfileId,
        paymentId,
        paymentNumber,
        paymentDate: draft.paymentDate,
        supplierId,
        supplierName: purchase.supplierName,
        paymentMode: draft.paymentMode,
        amountPaise: draft.amountPaise,
        purchaseNumber: purchase.purchaseNumber,
        referenceNumber: draft.referenceNumber,
        requestId,
      });
      glStatements = preparedGl.statements;
    }
  } catch (error) {
    if (error instanceof GlDomainError) {
      throw new SupplierPaymentError(error.message, error.status);
    }
    throw error;
  }

  const audit = await prepareAuditEventStatement({
    vendorId,
    actorProfileId,
    action: "supplier_payment.completed",
    entityType: "supplier_payment",
    entityId: paymentId,
    after: {
      paymentNumber,
      supplierId,
      purchaseOrderId: purchase.id,
      amountPaise: draft.amountPaise,
      paymentMode: draft.paymentMode,
      referenceNumber: draft.referenceNumber,
      paymentDate: draft.paymentDate,
      accountingMode: accountingMode.mode,
    },
    reason: draft.notes || `Payment against ${purchase.purchaseNumber}`,
    requestId,
  }, db);

  const accountingStatements: D1PreparedStatement[] =
    accountingMode.mode === "gl"
      ? glStatements
      : [
          db.prepare(`
            INSERT INTO ledger_entries
              (vendor_id, account_code, entry_date, description, debit_paise, credit_paise,
               reference_type, reference_id, created_by_profile_id)
            VALUES (?, 'ACCOUNTS_PAYABLE', ?, ?, ?, 0, 'supplier_payment', ?, ?)
          `).bind(
            vendorId, draft.paymentDate,
            `Supplier payment ${paymentNumber} · ${purchase.supplierName} (${purchase.invoiceNumber})`,
            draft.amountPaise, paymentId, actorProfileId,
          ),
          db.prepare(`
            INSERT INTO ledger_entries
              (vendor_id, account_code, entry_date, description, debit_paise, credit_paise,
               reference_type, reference_id, created_by_profile_id)
            VALUES (?, ?, ?, ?, 0, ?, 'supplier_payment', ?, ?)
          `).bind(
            vendorId, creditAccount, draft.paymentDate,
            `Supplier settlement ${paymentNumber} (${draft.paymentMode})`,
            draft.amountPaise, paymentId, actorProfileId,
          ),
        ];

  try {
    await db.batch([
      db.prepare(`
        INSERT INTO supplier_payments
          (id, payment_number, vendor_id, supplier_id, purchase_order_id, idempotency_key,
           request_fingerprint, amount_paise, payment_mode, reference_number, payment_date, notes,
           status, created_by_profile_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?)
      `).bind(
        paymentId, paymentNumber, vendorId, supplierId, purchase.id, draft.idempotencyKey,
        fingerprint, draft.amountPaise, draft.paymentMode, draft.referenceNumber, draft.paymentDate,
        draft.notes, actorProfileId,
      ),
      db.prepare(`
        UPDATE purchase_orders
        SET paid_paise = COALESCE((
              SELECT SUM(sp.amount_paise) FROM supplier_payments sp
              WHERE sp.purchase_order_id = purchase_orders.id
                AND sp.vendor_id = purchase_orders.vendor_id
                AND sp.status = 'completed'
            ), 0),
            payment_status = CASE
              WHEN status IN ('received', 'posted') AND COALESCE((
                SELECT SUM(sp.amount_paise) FROM supplier_payments sp
                WHERE sp.purchase_order_id = purchase_orders.id
                  AND sp.vendor_id = purchase_orders.vendor_id
                  AND sp.status = 'completed'
              ), 0) >= MAX(0, ${receivedPurchaseLiabilitySql("purchase_orders")} - COALESCE((
                SELECT SUM(sr.total_paise) FROM supplier_returns sr
                WHERE sr.purchase_order_id = purchase_orders.id
                  AND sr.vendor_id = purchase_orders.vendor_id
                  AND sr.status = 'completed'
              ), 0)) THEN 'paid'
              WHEN COALESCE((
                SELECT SUM(sp.amount_paise) FROM supplier_payments sp
                WHERE sp.purchase_order_id = purchase_orders.id
                  AND sp.vendor_id = purchase_orders.vendor_id
                  AND sp.status = 'completed'
              ), 0) > 0 THEN 'partially_paid'
              ELSE 'unpaid'
            END
        WHERE id = ? AND vendor_id = ?
      `).bind(purchase.id, vendorId),
      ...accountingStatements,
      audit,
    ]);
  } catch (error) {
    const raced = await findExistingSupplierPayment(db, vendorId, draft.idempotencyKey).catch(() => null);
    if (raced) {
      if (raced.supplierId !== supplierId || raced.requestFingerprint !== fingerprint) {
        throw new SupplierPaymentError("This idempotency key was already used for a different supplier payment", 409);
      }
      return { payment: raced, replayed: true as const };
    }
    const message = error instanceof Error ? error.message : String(error);
    if (/supplier_payment_invalid|UNIQUE constraint failed/i.test(message)) {
      throw new SupplierPaymentError("Supplier payable balance changed while saving this payment. Refresh and retry.", 409);
    }
    try {
      mapPostingDbError(error);
    } catch (mapped) {
      if (mapped instanceof GlDomainError) {
        throw new SupplierPaymentError(mapped.message, mapped.status);
      }
      throw mapped;
    }
  }

  const saved = await findExistingSupplierPayment(db, vendorId, draft.idempotencyKey);
  if (!saved) throw new Error("Completed supplier payment could not be loaded");
  return { payment: saved, replayed: false as const };
}

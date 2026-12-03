import type { DbClient, DbTransaction } from "../db/client.ts";
import { isPgDomainTriggerError, isPgUniqueViolation } from "../db/pg-errors.ts";
import { appendAuditEventInTransaction, prepareAuditEventStatement } from "./audit.ts";
import { istDateString } from "./date-controls.ts";
import { assertNoLegacyDualPosting, resolveVendorAccountingMode } from "./gl-cutover.ts";
import { mapPostingDbError } from "./gl-posting.ts";
import { GlDomainError, hasTableColumn } from "./gl-shared.ts";
import { prepareCustomerCreditCollectionGlStatements } from "./sales-gl.ts";
import { allocateEntityId } from "./sequence.ts";
import { sha256Hex } from "./signatures.ts";

export type CustomerReceivableDb = D1Database | DbClient | DbTransaction;

function isPgReceivableDb(db: CustomerReceivableDb): db is DbClient | DbTransaction {
  return Boolean(db && typeof db === "object" && "engine" in db && db.engine === "postgres");
}

async function runInPgReceivableTx<T>(
  db: DbClient | DbTransaction,
  fn: (tx: DbTransaction) => Promise<T>,
): Promise<T> {
  return db.isTransaction ? fn(db) : db.transaction(fn);
}

export const RECEIVABLE_COLLECTION_MODES = ["cash", "upi", "card", "bank_transfer"] as const;
export type ReceivableCollectionMode = typeof RECEIVABLE_COLLECTION_MODES[number];

export class CustomerReceivableError extends Error {
  readonly status: number;

  constructor(message: string, status = 409) {
    super(message);
    this.name = "CustomerReceivableError";
    this.status = status;
  }
}

export function receivableDebitAccount(paymentMode: ReceivableCollectionMode): "CASH_ON_HAND" | "BANK_CLEARING" {
  return paymentMode === "cash" ? "CASH_ON_HAND" : "BANK_CLEARING";
}

export type VendorReceivableRow = {
  offlineSaleId: number;
  saleNumber: string;
  vendorId: number;
  customerProfileId: number;
  customerName: string;
  customerPhone: string;
  totalPaise: number;
  returnedPaise: number;
  collectedPaise: number;
  outstandingPaise: number;
  saleDate: string;
  createdAt: string;
};

export type CustomerReceivableRow = VendorReceivableRow & {
  businessName: string;
};

export type CreditCollectionRow = {
  id: number;
  collectionNumber: string;
  offlineSaleId: number;
  saleNumber: string;
  customerProfileId: number;
  customerName: string;
  amountPaise: number;
  paymentMode: ReceivableCollectionMode;
  referenceNumber: string;
  collectionDate: string;
  notes: string;
  status: string;
  createdAt: string;
};

type ParsedCollectionDraft = {
  offlineSaleId: number;
  amountPaise: number;
  paymentMode: ReceivableCollectionMode;
  referenceNumber: string;
  collectionDate: string;
  notes: string;
  idempotencyKey: string;
};

function parseIsoDate(value: string, todayIst: string) {
  const normalized = value.trim() || todayIst;
  const parsed = new Date(`${normalized}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized) || Number.isNaN(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== normalized) {
    throw new CustomerReceivableError("Collection date must use YYYY-MM-DD", 400);
  }
  if (normalized > todayIst) {
    throw new CustomerReceivableError("Collection date cannot be in the future", 400);
  }
  return normalized;
}

export function parseCreditCollectionDraft(body: unknown, todayIso?: string): ParsedCollectionDraft {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new CustomerReceivableError("Credit collection payload is invalid", 400);
  }
  const raw = body as Record<string, unknown>;
  const offlineSaleId = Number(raw.offlineSaleId);
  const amountPaise = raw.amountPaise !== undefined
    ? Number(raw.amountPaise)
    : Math.round(Number(raw.amountRupees) * 100);
  const paymentMode = String(raw.paymentMode ?? "").trim().toLowerCase() as ReceivableCollectionMode;
  const referenceNumber = String(raw.referenceNumber ?? "").trim().slice(0, 100);
  const notes = String(raw.notes ?? "").trim().slice(0, 300);
  const key = String(raw.idempotencyKey ?? "").trim();
  const todayIst = todayIso ?? istDateString();
  const collectionDate = parseIsoDate(String(raw.collectionDate ?? ""), todayIst);

  if (!Number.isInteger(offlineSaleId) || offlineSaleId < 1) {
    throw new CustomerReceivableError("Select a valid credit sale invoice", 400);
  }
  if (!Number.isSafeInteger(amountPaise) || amountPaise < 1 || amountPaise > 1_000_000_000) {
    throw new CustomerReceivableError("Collection amount must be a positive paise integer", 400);
  }
  if (!RECEIVABLE_COLLECTION_MODES.includes(paymentMode)) {
    throw new CustomerReceivableError("Collection payment mode is invalid", 400);
  }
  if (paymentMode !== "cash" && referenceNumber.length < 2) {
    throw new CustomerReceivableError("Reference number or UTR is required for non-cash collections", 400);
  }
  if (key.length < 8 || key.length > 100 || !/^[A-Za-z0-9._:-]+$/.test(key)) {
    throw new CustomerReceivableError("A valid idempotency key is required", 400);
  }

  return {
    offlineSaleId,
    amountPaise,
    paymentMode,
    referenceNumber,
    collectionDate,
    notes,
    idempotencyKey: key,
  };
}

async function collectionRequestFingerprint(draft: ParsedCollectionDraft) {
  return sha256Hex(JSON.stringify(draft));
}

async function findExistingCollection(db: D1Database, vendorId: number, key: string) {
  return db.prepare(`
    SELECT c.id, c.collection_number AS collectionNumber, c.offline_sale_id AS offlineSaleId,
      sale.sale_number AS saleNumber, c.customer_profile_id AS customerProfileId,
      sale.customer_name AS customerName, c.amount_paise AS amountPaise,
      c.payment_mode AS paymentMode, c.reference_number AS referenceNumber,
      c.collection_date AS collectionDate, c.notes, c.status,
      c.request_fingerprint AS requestFingerprint, c.created_at AS createdAt
    FROM customer_credit_collections c
    JOIN offline_sales sale ON sale.id = c.offline_sale_id
    WHERE c.vendor_id = ? AND c.idempotency_key = ?
    LIMIT 1
  `).bind(vendorId, key).first<CreditCollectionRow & { requestFingerprint: string }>();
}

async function findExistingCollectionPg(db: DbClient | DbTransaction, vendorId: number, key: string) {
  return db.queryOne<CreditCollectionRow & { requestFingerprint: string }>(`
    SELECT c.id, c.collection_number AS "collectionNumber", c.offline_sale_id AS "offlineSaleId",
      sale.sale_number AS "saleNumber", c.customer_profile_id AS "customerProfileId",
      sale.customer_name AS "customerName", c.amount_paise AS "amountPaise",
      c.payment_mode AS "paymentMode", c.reference_number AS "referenceNumber",
      c.collection_date AS "collectionDate", c.notes, c.status,
      c.request_fingerprint AS "requestFingerprint", c.created_at AS "createdAt"
    FROM customer_credit_collections c
    JOIN offline_sales sale ON sale.id = c.offline_sale_id
    WHERE c.vendor_id = $1 AND c.idempotency_key = $2
    LIMIT 1
  `, [vendorId, key]);
}

function buildReceivableProjectionSql(returnOffsetColumn: "sr.receivable_offset_paise" | "sr.refund_paise") {
  return `
  SELECT sale.id AS offlineSaleId, sale.sale_number AS saleNumber, sale.vendor_id AS vendorId,
    sale.customer_profile_id AS customerProfileId, sale.customer_name AS customerName,
    sale.customer_phone AS customerPhone, sale.total_paise AS totalPaise,
    COALESCE((SELECT SUM(${returnOffsetColumn}) FROM sales_returns sr
      WHERE sr.vendor_id = sale.vendor_id AND sr.source_type = 'offline'
        AND sr.source_id = sale.id AND sr.status <> 'cancelled'), 0) AS returnedPaise,
    COALESCE((SELECT SUM(c.amount_paise) FROM customer_credit_collections c
      WHERE c.offline_sale_id = sale.id AND c.vendor_id = sale.vendor_id AND c.status = 'completed'), 0) AS collectedPaise,
    MAX(0, sale.total_paise
      - COALESCE((SELECT SUM(${returnOffsetColumn}) FROM sales_returns sr
        WHERE sr.vendor_id = sale.vendor_id AND sr.source_type = 'offline'
          AND sr.source_id = sale.id AND sr.status <> 'cancelled'), 0)
      - COALESCE((SELECT SUM(c.amount_paise) FROM customer_credit_collections c
        WHERE c.offline_sale_id = sale.id AND c.vendor_id = sale.vendor_id AND c.status = 'completed'), 0)
    ) AS outstandingPaise,
    date(datetime(event.created_at, '+330 minutes')) AS saleDate,
    sale.created_at AS createdAt
  FROM offline_sales sale
  JOIN offline_sale_events event ON event.offline_sale_id = sale.id AND event.event_type = 'completed'
`;
}

function buildPgReceivableProjectionSql() {
  return `
  SELECT sale.id AS "offlineSaleId", sale.sale_number AS "saleNumber", sale.vendor_id AS "vendorId",
    sale.customer_profile_id AS "customerProfileId", sale.customer_name AS "customerName",
    sale.customer_phone AS "customerPhone", sale.total_paise AS "totalPaise",
    COALESCE((SELECT SUM(sr.receivable_offset_paise) FROM sales_returns sr
      WHERE sr.vendor_id = sale.vendor_id AND sr.source_type = 'offline'
        AND sr.source_id = sale.id AND sr.status <> 'cancelled'), 0)::bigint AS "returnedPaise",
    COALESCE((SELECT SUM(c.amount_paise) FROM customer_credit_collections c
      WHERE c.offline_sale_id = sale.id AND c.vendor_id = sale.vendor_id AND c.status = 'completed'), 0)::bigint AS "collectedPaise",
    GREATEST(0::bigint, sale.total_paise::bigint
      - COALESCE((SELECT SUM(sr.receivable_offset_paise) FROM sales_returns sr
        WHERE sr.vendor_id = sale.vendor_id AND sr.source_type = 'offline'
          AND sr.source_id = sale.id AND sr.status <> 'cancelled'), 0)::bigint
      - COALESCE((SELECT SUM(c.amount_paise) FROM customer_credit_collections c
        WHERE c.offline_sale_id = sale.id AND c.vendor_id = sale.vendor_id AND c.status = 'completed'), 0)::bigint
    )::bigint AS "outstandingPaise",
    TO_CHAR((event.created_at AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS "saleDate",
    sale.created_at AS "createdAt"
  FROM offline_sales sale
  JOIN offline_sale_events event ON event.offline_sale_id = sale.id AND event.event_type = 'completed'
`;
}

export async function listVendorReceivables(
  db: CustomerReceivableDb,
  vendorId: number,
  options: { includeSettled?: boolean; customerProfileId?: number | null } = {},
) {
  const includeSettled = Boolean(options.includeSettled);
  const customerProfileId = options.customerProfileId ?? null;
  if (isPgReceivableDb(db)) {
    const projectionSql = buildPgReceivableProjectionSql();
    const [receivablesResult, collectionsResult] = await Promise.all([
      db.query<VendorReceivableRow>(`
        WITH projected AS (${projectionSql}
          WHERE sale.vendor_id = $1 AND sale.payment_mode = 'credit' AND sale.customer_profile_id IS NOT NULL
            AND ($2::bigint IS NULL OR sale.customer_profile_id = $2))
        SELECT * FROM projected
        WHERE ($3::boolean = TRUE OR "outstandingPaise" > 0)
        ORDER BY "offlineSaleId" DESC
        LIMIT 150
      `, [vendorId, customerProfileId, includeSettled]),
      db.query<CreditCollectionRow>(`
        SELECT c.id, c.collection_number AS "collectionNumber", c.offline_sale_id AS "offlineSaleId",
          sale.sale_number AS "saleNumber", c.customer_profile_id AS "customerProfileId",
          sale.customer_name AS "customerName", c.amount_paise AS "amountPaise",
          c.payment_mode AS "paymentMode", c.reference_number AS "referenceNumber",
          c.collection_date AS "collectionDate", c.notes, c.status, c.created_at AS "createdAt"
        FROM customer_credit_collections c
        JOIN offline_sales sale ON sale.id = c.offline_sale_id
        WHERE c.vendor_id = $1 AND ($2::bigint IS NULL OR c.customer_profile_id = $2)
        ORDER BY c.collection_date DESC, c.id DESC
        LIMIT 100
      `, [vendorId, customerProfileId]),
    ]);
    const receivables = receivablesResult.rows;
    return {
      receivables,
      collections: collectionsResult.rows,
      summary: {
        openInvoices: receivables.filter((row) => row.outstandingPaise > 0).length,
        totalOutstandingPaise: receivables.reduce((sum, row) => sum + Number(row.outstandingPaise), 0),
        totalCollectedPaise: receivables.reduce((sum, row) => sum + Number(row.collectedPaise), 0),
      },
    };
  }

  const hasReturnOffset = await hasTableColumn(db, "sales_returns", "receivable_offset_paise");
  const projectionSql = buildReceivableProjectionSql(hasReturnOffset ? "sr.receivable_offset_paise" : "sr.refund_paise");
  const [rows, collections] = await Promise.all([
    db.prepare(`
      WITH projected AS (${projectionSql}
        WHERE sale.vendor_id = ? AND sale.payment_mode = 'credit' AND sale.customer_profile_id IS NOT NULL
          AND (? IS NULL OR sale.customer_profile_id = ?))
      SELECT * FROM projected
      WHERE (? = 1 OR outstandingPaise > 0)
      ORDER BY offlineSaleId DESC
      LIMIT 150
    `).bind(vendorId, customerProfileId, customerProfileId, includeSettled ? 1 : 0).all<VendorReceivableRow>(),
    db.prepare(`
      SELECT c.id, c.collection_number AS collectionNumber, c.offline_sale_id AS offlineSaleId,
        sale.sale_number AS saleNumber, c.customer_profile_id AS customerProfileId,
        sale.customer_name AS customerName, c.amount_paise AS amountPaise,
        c.payment_mode AS paymentMode, c.reference_number AS referenceNumber,
        c.collection_date AS collectionDate, c.notes, c.status, c.created_at AS createdAt
      FROM customer_credit_collections c
      JOIN offline_sales sale ON sale.id = c.offline_sale_id
      WHERE c.vendor_id = ? AND (? IS NULL OR c.customer_profile_id = ?)
      ORDER BY c.collection_date DESC, c.id DESC
      LIMIT 100
    `).bind(vendorId, customerProfileId, customerProfileId).all<CreditCollectionRow>(),
  ]);

  const summary = {
    openInvoices: rows.results.filter((row) => row.outstandingPaise > 0).length,
    totalOutstandingPaise: rows.results.reduce((sum, row) => sum + Number(row.outstandingPaise), 0),
    totalCollectedPaise: rows.results.reduce((sum, row) => sum + Number(row.collectedPaise), 0),
  };

  return {
    receivables: rows.results,
    collections: collections.results,
    summary,
  };
}

export async function listCustomerReceivables(db: CustomerReceivableDb, customerProfileId: number) {
  if (isPgReceivableDb(db)) {
    const projectionSql = buildPgReceivableProjectionSql();
    const [receivablesResult, collectionsResult] = await Promise.all([
      db.query<CustomerReceivableRow>(`
        SELECT projected.*, v.business_name AS "businessName"
        FROM (${projectionSql}
          WHERE sale.customer_profile_id = $1 AND sale.payment_mode = 'credit') projected
        JOIN vendors v ON v.id = projected."vendorId"
        ORDER BY projected."offlineSaleId" DESC
        LIMIT 100
      `, [customerProfileId]),
      db.query<CreditCollectionRow>(`
        SELECT c.id, c.collection_number AS "collectionNumber", c.offline_sale_id AS "offlineSaleId",
          sale.sale_number AS "saleNumber", c.customer_profile_id AS "customerProfileId",
          sale.customer_name AS "customerName", c.amount_paise AS "amountPaise",
          c.payment_mode AS "paymentMode", c.reference_number AS "referenceNumber",
          c.collection_date AS "collectionDate", c.notes, c.status, c.created_at AS "createdAt"
        FROM customer_credit_collections c
        JOIN offline_sales sale ON sale.id = c.offline_sale_id
        WHERE c.customer_profile_id = $1
        ORDER BY c.collection_date DESC, c.id DESC
        LIMIT 100
      `, [customerProfileId]),
    ]);
    return {
      receivables: receivablesResult.rows,
      collections: collectionsResult.rows,
      totalOutstandingPaise: receivablesResult.rows.reduce((sum, row) => sum + Number(row.outstandingPaise), 0),
    };
  }

  const hasReturnOffset = await hasTableColumn(db, "sales_returns", "receivable_offset_paise");
  const projectionSql = buildReceivableProjectionSql(hasReturnOffset ? "sr.receivable_offset_paise" : "sr.refund_paise");
  const [receivables, collections] = await Promise.all([
    db.prepare(`
      SELECT projected.*, v.business_name AS businessName
      FROM (${projectionSql}
        WHERE sale.customer_profile_id = ? AND sale.payment_mode = 'credit') projected
      JOIN vendors v ON v.id = projected.vendorId
      ORDER BY projected.offlineSaleId DESC
      LIMIT 100
    `).bind(customerProfileId).all<CustomerReceivableRow>(),
    db.prepare(`
      SELECT c.id, c.collection_number AS collectionNumber, c.offline_sale_id AS offlineSaleId,
        sale.sale_number AS saleNumber, c.customer_profile_id AS customerProfileId,
        sale.customer_name AS customerName, c.amount_paise AS amountPaise,
        c.payment_mode AS paymentMode, c.reference_number AS referenceNumber,
        c.collection_date AS collectionDate, c.notes, c.status, c.created_at AS createdAt
      FROM customer_credit_collections c
      JOIN offline_sales sale ON sale.id = c.offline_sale_id
      WHERE c.customer_profile_id = ?
      ORDER BY c.collection_date DESC, c.id DESC
      LIMIT 100
    `).bind(customerProfileId).all<CreditCollectionRow>(),
  ]);

  return {
    receivables: receivables.results,
    collections: collections.results,
    totalOutstandingPaise: receivables.results.reduce((sum, row) => sum + Number(row.outstandingPaise), 0),
  };
}

async function recordCustomerCreditCollectionPg(input: {
  db: DbClient | DbTransaction;
  vendorId: number;
  actorProfileId: number;
  draft: ParsedCollectionDraft;
  fingerprint: string;
  requestId: string;
}) {
  const { db, vendorId, actorProfileId, draft, fingerprint, requestId } = input;
  const quickPrior = await findExistingCollectionPg(db, vendorId, draft.idempotencyKey);
  if (quickPrior) {
    if (quickPrior.requestFingerprint !== fingerprint) {
      throw new CustomerReceivableError("This idempotency key was already used for a different credit collection", 409);
    }
    return { collection: quickPrior, replayed: true as const };
  }

  try {
    return await runInPgReceivableTx(db, async (tx) => {
      const sale = await tx.queryOne<{
        id: number;
        saleNumber: string;
        customerProfileId: number | null;
        customerName: string;
        paymentMode: string;
        totalPaise: number;
      }>(`
        SELECT sale.id, sale.sale_number AS "saleNumber", sale.customer_profile_id AS "customerProfileId",
          sale.customer_name AS "customerName", sale.payment_mode AS "paymentMode", sale.total_paise AS "totalPaise"
        FROM offline_sales sale
        JOIN offline_sale_events event ON event.offline_sale_id = sale.id AND event.event_type = 'completed'
        WHERE sale.id = $1 AND sale.vendor_id = $2
        FOR UPDATE OF sale
      `, [draft.offlineSaleId, vendorId]);

      const prior = await findExistingCollectionPg(tx, vendorId, draft.idempotencyKey);
      if (prior) {
        if (prior.requestFingerprint !== fingerprint) {
          throw new CustomerReceivableError("This idempotency key was already used for a different credit collection", 409);
        }
        return { collection: prior, replayed: true as const };
      }

      if (!sale) {
        throw new CustomerReceivableError("Completed counter sale not found", 404);
      }
      if (sale.paymentMode !== "credit" || !sale.customerProfileId) {
        throw new CustomerReceivableError("Only customer-linked credit counter sales accept receivable collections", 409);
      }

      const totals = await tx.queryOne<{ returnedPaise: number; collectedPaise: number }>(`
        SELECT
          COALESCE((SELECT SUM(sr.receivable_offset_paise) FROM sales_returns sr
            WHERE sr.vendor_id = $1 AND sr.source_type = 'offline'
              AND sr.source_id = $2 AND sr.status <> 'cancelled'), 0)::bigint AS "returnedPaise",
          COALESCE((SELECT SUM(c.amount_paise) FROM customer_credit_collections c
            WHERE c.offline_sale_id = $2 AND c.vendor_id = $1 AND c.status = 'completed'), 0)::bigint AS "collectedPaise"
      `, [vendorId, sale.id]);

      const returnedPaise = Number(totals?.returnedPaise ?? 0);
      const collectedPaise = Number(totals?.collectedPaise ?? 0);
      const netReceivablePaise = Math.max(0, Number(sale.totalPaise) - returnedPaise);
      const outstandingPaise = Math.max(0, netReceivablePaise - collectedPaise);
      if (outstandingPaise <= 0) {
        throw new CustomerReceivableError("This credit sale has already been fully settled", 409);
      }
      if (draft.amountPaise > outstandingPaise) {
        throw new CustomerReceivableError("Collection amount exceeds the remaining receivable balance", 409);
      }

      let accountingMode;
      try {
        accountingMode = await resolveVendorAccountingMode(tx, vendorId, draft.collectionDate);
      } catch (error) {
        if (error instanceof GlDomainError) {
          throw new CustomerReceivableError(error.message, error.status);
        }
        throw error;
      }
      if (accountingMode.mode === "gl") {
        throw new CustomerReceivableError(
          "GL accounting mode is not yet enabled on PostgreSQL for customer credit collections",
          409,
        );
      }
      assertNoLegacyDualPosting(accountingMode.mode, "legacy", "customer credit collection");

      const collectionNumber = `COL-${draft.collectionDate.replaceAll("-", "")}-${crypto.randomUUID().replaceAll("-", "").slice(0, 8).toUpperCase()}`;
      const inserted = await tx.queryOne<{ id: number }>(`
        INSERT INTO customer_credit_collections
          (collection_number, vendor_id, offline_sale_id, customer_profile_id, idempotency_key,
           request_fingerprint, amount_paise, payment_mode, reference_number, collection_date, notes,
           status, created_by_profile_id)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::date, $11, 'completed', $12)
        RETURNING id
      `, [
        collectionNumber, vendorId, sale.id, sale.customerProfileId, draft.idempotencyKey,
        fingerprint, draft.amountPaise, draft.paymentMode, draft.referenceNumber, draft.collectionDate,
        draft.notes, actorProfileId,
      ]);
      const collectionId = inserted?.id;
      if (!collectionId || !Number.isInteger(collectionId) || collectionId < 1) {
        throw new Error("Credit collection identifier could not be allocated");
      }

      const debitAccount = receivableDebitAccount(draft.paymentMode);
      await tx.execute(`
        INSERT INTO ledger_entries
          (vendor_id, account_code, entry_date, description, debit_paise, credit_paise,
           reference_type, reference_id, created_by_profile_id)
        VALUES
          ($1, $2, $3::date, $4, $5, 0, 'customer_credit_collection', $6, $7),
          ($1, 'ACCOUNTS_RECEIVABLE', $3::date, $8, 0, $5, 'customer_credit_collection', $6, $7)
      `, [
        vendorId,
        debitAccount,
        draft.collectionDate,
        `Receivable collection ${collectionNumber} · ${sale.customerName} (${sale.saleNumber})`,
        draft.amountPaise,
        collectionId,
        actorProfileId,
        `Receivable settled ${collectionNumber} · ${sale.saleNumber}`,
      ]);

      await appendAuditEventInTransaction(tx, {
        vendorId,
        actorProfileId,
        action: "customer_credit_collection.completed",
        entityType: "customer_credit_collection",
        entityId: collectionId,
        after: {
          collectionNumber,
          offlineSaleId: sale.id,
          customerProfileId: sale.customerProfileId,
          amountPaise: draft.amountPaise,
          paymentMode: draft.paymentMode,
          referenceNumber: draft.referenceNumber,
          collectionDate: draft.collectionDate,
          accountingMode: accountingMode.mode,
        },
        reason: draft.notes || `Collection against ${sale.saleNumber}`,
        requestId,
      });

      const saved = await findExistingCollectionPg(tx, vendorId, draft.idempotencyKey);
      if (!saved) throw new Error("Completed credit collection could not be loaded");
      return { collection: saved, replayed: false as const };
    });
  } catch (error) {
    if (error instanceof CustomerReceivableError) throw error;
    const raced = await findExistingCollectionPg(db, vendorId, draft.idempotencyKey).catch(() => null);
    if (raced) {
      if (raced.requestFingerprint !== fingerprint) {
        throw new CustomerReceivableError("This idempotency key was already used for a different credit collection", 409);
      }
      return { collection: raced, replayed: true as const };
    }
    if (isPgDomainTriggerError(error) || isPgUniqueViolation(error)) {
      throw new CustomerReceivableError("Receivable balance changed while saving this collection. Refresh and retry.", 409);
    }
    throw error;
  }
}

export async function recordCustomerCreditCollection(input: {
  db: CustomerReceivableDb;
  vendorId: number;
  actorProfileId: number;
  body: unknown;
  todayIso?: string;
  requestId?: string;
}) {
  const { db, vendorId, actorProfileId, requestId = "" } = input;
  const draft = parseCreditCollectionDraft(input.body, input.todayIso);
  const fingerprint = await collectionRequestFingerprint(draft);

  if (isPgReceivableDb(db)) {
    return recordCustomerCreditCollectionPg({
      db,
      vendorId,
      actorProfileId,
      draft,
      fingerprint,
      requestId,
    });
  }

  const prior = await findExistingCollection(db, vendorId, draft.idempotencyKey);
  if (prior) {
    if (prior.requestFingerprint !== fingerprint) {
      throw new CustomerReceivableError("This idempotency key was already used for a different credit collection", 409);
    }
    return { collection: prior, replayed: true as const };
  }

  const hasReturnOffset = await hasTableColumn(db, "sales_returns", "receivable_offset_paise");
  const returnOffsetColumn = hasReturnOffset ? "sr.receivable_offset_paise" : "sr.refund_paise";
  const sale = await db.prepare(`
    SELECT sale.id, sale.sale_number AS saleNumber, sale.customer_profile_id AS customerProfileId,
      sale.customer_name AS customerName, sale.payment_mode AS paymentMode, sale.total_paise AS totalPaise,
      COALESCE((SELECT SUM(${returnOffsetColumn}) FROM sales_returns sr
        WHERE sr.vendor_id = sale.vendor_id AND sr.source_type = 'offline'
          AND sr.source_id = sale.id AND sr.status <> 'cancelled'), 0) AS returnedPaise,
      COALESCE((SELECT SUM(c.amount_paise) FROM customer_credit_collections c
        WHERE c.offline_sale_id = sale.id AND c.vendor_id = sale.vendor_id AND c.status = 'completed'), 0) AS collectedPaise
    FROM offline_sales sale
    JOIN offline_sale_events event ON event.offline_sale_id = sale.id AND event.event_type = 'completed'
    WHERE sale.id = ? AND sale.vendor_id = ?
    LIMIT 1
  `).bind(draft.offlineSaleId, vendorId).first<{
    id: number;
    saleNumber: string;
    customerProfileId: number | null;
    customerName: string;
    paymentMode: string;
    totalPaise: number;
    returnedPaise: number;
    collectedPaise: number;
  }>();
  if (!sale) {
    throw new CustomerReceivableError("Completed counter sale not found", 404);
  }
  if (sale.paymentMode !== "credit" || !sale.customerProfileId) {
    throw new CustomerReceivableError("Only customer-linked credit counter sales accept receivable collections", 409);
  }

  const netReceivablePaise = Math.max(0, Number(sale.totalPaise) - Number(sale.returnedPaise));
  const outstandingPaise = Math.max(0, netReceivablePaise - Number(sale.collectedPaise));
  if (outstandingPaise <= 0) {
    throw new CustomerReceivableError("This credit sale has already been fully settled", 409);
  }
  if (draft.amountPaise > outstandingPaise) {
    throw new CustomerReceivableError("Collection amount exceeds the remaining receivable balance", 409);
  }

  let accountingMode;
  try {
    accountingMode = await resolveVendorAccountingMode(db, vendorId, draft.collectionDate);
  } catch (error) {
    if (error instanceof GlDomainError) {
      throw new CustomerReceivableError(error.message, error.status);
    }
    throw error;
  }

  const collectionId = await allocateEntityId(db, "customer_credit_collections");
  if (!Number.isInteger(collectionId) || collectionId < 1) {
    throw new Error("Credit collection identifier could not be allocated");
  }
  const collectionNumber = `COL-${draft.collectionDate.replaceAll("-", "")}-${crypto.randomUUID().replaceAll("-", "").slice(0, 8).toUpperCase()}`;
  const debitAccount = receivableDebitAccount(draft.paymentMode);
  const audit = await prepareAuditEventStatement({
    vendorId,
    actorProfileId,
    action: "customer_credit_collection.completed",
    entityType: "customer_credit_collection",
    entityId: collectionId,
    after: {
      collectionNumber,
      offlineSaleId: sale.id,
      customerProfileId: sale.customerProfileId,
      amountPaise: draft.amountPaise,
      paymentMode: draft.paymentMode,
      referenceNumber: draft.referenceNumber,
      collectionDate: draft.collectionDate,
      accountingMode: accountingMode.mode,
    },
    reason: draft.notes || `Collection against ${sale.saleNumber}`,
    requestId,
  }, db);

  const ledgerStatements: D1PreparedStatement[] = [];
  if (accountingMode.mode === "gl") {
    assertNoLegacyDualPosting(accountingMode.mode, "gl", "customer credit collection");
    try {
      const glPrepared = await prepareCustomerCreditCollectionGlStatements({
        db,
        vendorId,
        actorProfileId,
        collectionId,
        collectionNumber,
        collectionDate: draft.collectionDate,
        customerProfileId: sale.customerProfileId,
        saleNumber: sale.saleNumber,
        paymentMode: draft.paymentMode,
        amountPaise: draft.amountPaise,
        referenceNumber: draft.referenceNumber,
        idempotencyKey: draft.idempotencyKey,
        requestId,
      });
      ledgerStatements.push(...glPrepared.statements);
    } catch (error) {
      if (error instanceof GlDomainError) {
        throw new CustomerReceivableError(error.message, error.status);
      }
      throw error;
    }
  } else {
    assertNoLegacyDualPosting(accountingMode.mode, "legacy", "customer credit collection");
    ledgerStatements.push(
      db.prepare(`
        INSERT INTO ledger_entries
          (vendor_id, account_code, entry_date, description, debit_paise, credit_paise,
           reference_type, reference_id, created_by_profile_id)
        VALUES (?, ?, ?, ?, ?, 0, 'customer_credit_collection', ?, ?)
      `).bind(
        vendorId, debitAccount, draft.collectionDate,
        `Receivable collection ${collectionNumber} · ${sale.customerName} (${sale.saleNumber})`,
        draft.amountPaise, collectionId, actorProfileId,
      ),
      db.prepare(`
        INSERT INTO ledger_entries
          (vendor_id, account_code, entry_date, description, debit_paise, credit_paise,
           reference_type, reference_id, created_by_profile_id)
        VALUES (?, 'ACCOUNTS_RECEIVABLE', ?, ?, 0, ?, 'customer_credit_collection', ?, ?)
      `).bind(
        vendorId, draft.collectionDate,
        `Receivable settled ${collectionNumber} · ${sale.saleNumber}`,
        draft.amountPaise, collectionId, actorProfileId,
      ),
    );
  }

  try {
    await db.batch([
      db.prepare(`
        INSERT INTO customer_credit_collections
          (id, collection_number, vendor_id, offline_sale_id, customer_profile_id, idempotency_key,
           request_fingerprint, amount_paise, payment_mode, reference_number, collection_date, notes,
           status, created_by_profile_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?)
      `).bind(
        collectionId, collectionNumber, vendorId, sale.id, sale.customerProfileId, draft.idempotencyKey,
        fingerprint, draft.amountPaise, draft.paymentMode, draft.referenceNumber, draft.collectionDate,
        draft.notes, actorProfileId,
      ),
      ...ledgerStatements,
      audit,
    ]);
  } catch (error) {
    const raced = await findExistingCollection(db, vendorId, draft.idempotencyKey).catch(() => null);
    if (raced) {
      if (raced.requestFingerprint !== fingerprint) {
        throw new CustomerReceivableError("This idempotency key was already used for a different credit collection", 409);
      }
      return { collection: raced, replayed: true as const };
    }
    const message = error instanceof Error ? error.message : String(error);
    if (/customer_credit_collection_invalid|UNIQUE constraint failed/i.test(message)) {
      throw new CustomerReceivableError("Receivable balance changed while saving this collection. Refresh and retry.", 409);
    }
    try {
      mapPostingDbError(error);
    } catch (mapped) {
      if (mapped instanceof GlDomainError) {
        throw new CustomerReceivableError(mapped.message, mapped.status);
      }
      throw mapped;
    }
  }

  const saved = await findExistingCollection(db, vendorId, draft.idempotencyKey);
  if (!saved) throw new Error("Completed credit collection could not be loaded");
  return { collection: saved, replayed: false as const };
}

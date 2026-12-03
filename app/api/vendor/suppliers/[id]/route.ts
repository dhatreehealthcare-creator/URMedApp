import type { DbClient } from "../../../../../db/client";
import { withDomainDb } from "../../../../../db/runtime";
import { errorResponse } from "../../../../../lib/auth-server";
import { requireVendorPermission } from "../../../../../lib/vendor-access";
import { parseSupplierHistoryPage } from "../../../../../lib/vendor-supplier-query";

function isPgClient(value: D1Database | DbClient): value is DbClient {
  return Boolean(value && typeof value === "object" && "engine" in value && value.engine === "postgres");
}

type SupplierDetailRow = {
  id: number;
  businessName: string;
  contactName: string;
  phone: string;
  email: string;
  address: string;
  gstNumber: string;
  drugLicenceNumber: string;
  status: string;
  createdAt: string;
  updatedAt: string;
};

type SupplierFinancialSummary = {
  purchaseCount: number;
  grossPurchasePaise: number;
  returnCount: number;
  returnPaise: number;
  payablePaise: number;
  unpaidPurchaseCount: number;
  lastPurchaseDate: string | null;
};

type SupplierPurchaseRow = {
  id: number;
  purchaseNumber: string;
  invoiceNumber: string;
  invoiceDate: string;
  subtotalPaise: number;
  taxPaise: number;
  totalPaise: number;
  paidPaise?: number;
  paymentStatus: string;
  status: string;
  postedAt: string | null;
  lineCount: number;
  unitCount: number;
  itemPreview: string;
};

type SupplierLedgerRow = {
  id: number;
  accountCode: string;
  entryDate: string;
  description: string;
  debitPaise: number;
  creditPaise: number;
  referenceType: string;
  referenceId: number;
  referenceNumber: string;
};

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { vendorId } = await requireVendorPermission(request, "purchase.write");
    const supplierId = Number((await context.params).id);
    if (!Number.isInteger(supplierId) || supplierId < 1) {
      return Response.json({ error: "Supplier is invalid" }, { status: 400 });
    }
    const history = parseSupplierHistoryPage(new URL(request.url));

    const payload = await withDomainDb(async (conn) => {
      if (isPgClient(conn)) {
        return conn.transaction(async (tx) => {
          const supplier = await tx.queryOne<SupplierDetailRow>(
            `
              SELECT
                id,
                business_name AS "businessName",
                contact_name AS "contactName",
                phone,
                email,
                address,
                gst_number AS "gstNumber",
                drug_licence_number AS "drugLicenceNumber",
                status,
                created_at AS "createdAt",
                updated_at AS "updatedAt"
              FROM suppliers
              WHERE id = $1 AND vendor_id = $2
              LIMIT 1
            `,
            [supplierId, vendorId],
          );
          if (!supplier) return null;

          const [summary, purchaseCount, purchaseResult, ledgerResult] = await Promise.all([
            tx.queryOne<SupplierFinancialSummary>(
              `
                SELECT
                  (SELECT COUNT(*)::int FROM purchase_orders purchase
                    WHERE purchase.vendor_id = $1 AND purchase.supplier_id = $2
                      AND purchase.status IN ('partially_received', 'received', 'posted')) AS "purchaseCount",
                  COALESCE((SELECT SUM(purchase.total_paise) FROM purchase_orders purchase
                    WHERE purchase.vendor_id = $1 AND purchase.supplier_id = $2
                      AND purchase.status IN ('partially_received', 'received', 'posted')), 0)::bigint AS "grossPurchasePaise",
                  (SELECT COUNT(*)::int FROM supplier_returns supplier_return
                    WHERE supplier_return.vendor_id = $1 AND supplier_return.supplier_id = $2
                      AND supplier_return.status = 'completed') AS "returnCount",
                  COALESCE((SELECT SUM(supplier_return.total_paise) FROM supplier_returns supplier_return
                    WHERE supplier_return.vendor_id = $1 AND supplier_return.supplier_id = $2
                      AND supplier_return.status = 'completed'), 0)::bigint AS "returnPaise",
                  (
                    COALESCE((SELECT SUM(ledger.credit_paise - ledger.debit_paise)
                      FROM ledger_entries ledger
                      JOIN purchase_orders purchase ON purchase.id = ledger.reference_id
                      WHERE ledger.vendor_id = $1 AND ledger.reference_type = 'purchase_order'
                        AND purchase.vendor_id = $1 AND purchase.supplier_id = $2
                        AND ledger.account_code IN ('ACCOUNTS_PAYABLE', 'SUPPLIER_PAYABLE')), 0)
                    + COALESCE((SELECT SUM(ledger.credit_paise - ledger.debit_paise)
                      FROM ledger_entries ledger
                      JOIN purchase_receipts receipt ON receipt.id = ledger.reference_id
                      JOIN purchase_orders purchase ON purchase.id = receipt.purchase_order_id
                      WHERE ledger.vendor_id = $1 AND ledger.reference_type = 'purchase_receipt'
                        AND receipt.vendor_id = $1 AND purchase.vendor_id = $1 AND purchase.supplier_id = $2
                        AND ledger.account_code IN ('ACCOUNTS_PAYABLE', 'SUPPLIER_PAYABLE')), 0)
                    + COALESCE((SELECT SUM(ledger.credit_paise - ledger.debit_paise)
                      FROM ledger_entries ledger
                      JOIN supplier_returns supplier_return ON supplier_return.id = ledger.reference_id
                      WHERE ledger.vendor_id = $1 AND ledger.reference_type = 'supplier_return'
                        AND supplier_return.vendor_id = $1 AND supplier_return.supplier_id = $2
                        AND ledger.account_code IN ('ACCOUNTS_PAYABLE', 'SUPPLIER_PAYABLE')), 0)
                    + COALESCE((SELECT SUM(ledger.credit_paise - ledger.debit_paise)
                      FROM ledger_entries ledger
                      JOIN supplier_payments payment ON payment.id = ledger.reference_id
                      WHERE ledger.vendor_id = $1 AND ledger.reference_type = 'supplier_payment'
                        AND payment.vendor_id = $1 AND payment.supplier_id = $2
                        AND ledger.account_code IN ('ACCOUNTS_PAYABLE', 'SUPPLIER_PAYABLE')), 0)
                    + COALESCE((SELECT SUM(jel.credit_paise - jel.debit_paise)
                      FROM journal_entry_lines jel
                      JOIN journal_entries je ON je.id = jel.journal_entry_id
                      JOIN chart_of_accounts coa ON coa.id = jel.account_id
                      WHERE je.entity_scope = 'vendor'
                        AND je.vendor_id = $1
                        AND je.status IN ('posted', 'reversed')
                        AND jel.party_type = 'supplier'
                        AND jel.party_id = $2
                        AND coa.code = '2011'), 0)
                  )::bigint AS "payablePaise",
                  (SELECT COUNT(*)::int FROM purchase_orders purchase
                    WHERE purchase.vendor_id = $1 AND purchase.supplier_id = $2
                      AND purchase.status IN ('partially_received', 'received', 'posted')
                      AND purchase.payment_status <> 'paid') AS "unpaidPurchaseCount",
                  (SELECT MAX(purchase.invoice_date) FROM purchase_orders purchase
                    WHERE purchase.vendor_id = $1 AND purchase.supplier_id = $2
                      AND purchase.status IN ('partially_received', 'received', 'posted')) AS "lastPurchaseDate"
              `,
              [vendorId, supplierId],
            ),
            tx.queryOne<{ count: number }>(
              `
                SELECT COUNT(*)::int AS count FROM purchase_orders
                WHERE vendor_id = $1 AND supplier_id = $2
                  AND status IN ('partially_received', 'received', 'posted')
              `,
              [vendorId, supplierId],
            ),
            tx.query<SupplierPurchaseRow>(
              `
                SELECT
                  purchase.id,
                  purchase.purchase_number AS "purchaseNumber",
                  purchase.invoice_number AS "invoiceNumber",
                  purchase.invoice_date AS "invoiceDate",
                  purchase.subtotal_paise AS "subtotalPaise",
                  purchase.tax_paise AS "taxPaise",
                  purchase.total_paise AS "totalPaise",
                  purchase.paid_paise AS "paidPaise",
                  purchase.payment_status AS "paymentStatus",
                  CASE WHEN purchase.status = 'posted' THEN 'received' ELSE purchase.status END AS status,
                  purchase.posted_at AS "postedAt",
                  COUNT(item.id)::int AS "lineCount",
                  COALESCE(SUM(item.received_quantity + item.received_free_quantity), 0)::int AS "unitCount",
                  COALESCE(
                    string_agg(
                      product.name || ' · ' || item.batch_number || ' × ' || (item.received_quantity + item.received_free_quantity)::text,
                      ', ' ORDER BY item.id
                    ),
                    ''
                  ) AS "itemPreview"
                FROM purchase_orders purchase
                LEFT JOIN purchase_order_items item ON item.purchase_order_id = purchase.id
                LEFT JOIN products product ON product.id = item.product_id
                WHERE purchase.vendor_id = $1 AND purchase.supplier_id = $2
                  AND purchase.status IN ('partially_received', 'received', 'posted')
                GROUP BY purchase.id
                ORDER BY purchase.invoice_date DESC, purchase.id DESC
                LIMIT $3 OFFSET $4
              `,
              [vendorId, supplierId, history.pageSize, (history.page - 1) * history.pageSize],
            ),
            tx.query<SupplierLedgerRow>(
              `
                SELECT id, "accountCode", "entryDate", description, "debitPaise", "creditPaise",
                  "referenceType", "referenceId", "referenceNumber"
                FROM (
                  SELECT
                    ledger.id,
                    ledger.account_code AS "accountCode",
                    ledger.entry_date::text AS "entryDate",
                    ledger.description,
                    ledger.debit_paise AS "debitPaise",
                    ledger.credit_paise AS "creditPaise",
                    ledger.reference_type AS "referenceType",
                    ledger.reference_id AS "referenceId",
                    COALESCE(
                      CASE
                        WHEN ledger.reference_type = 'purchase_order' THEN purchase.purchase_number
                        WHEN ledger.reference_type = 'purchase_receipt' THEN receipt.receipt_number
                        WHEN ledger.reference_type = 'supplier_payment' THEN payment.payment_number
                        ELSE supplier_return.return_number
                      END,
                      ''
                    ) AS "referenceNumber"
                  FROM ledger_entries ledger
                  LEFT JOIN purchase_orders purchase ON ledger.reference_type = 'purchase_order'
                    AND purchase.id = ledger.reference_id AND purchase.vendor_id = ledger.vendor_id
                  LEFT JOIN purchase_receipts receipt ON ledger.reference_type = 'purchase_receipt'
                    AND receipt.id = ledger.reference_id AND receipt.vendor_id = ledger.vendor_id
                  LEFT JOIN purchase_orders receipt_purchase ON receipt_purchase.id = receipt.purchase_order_id
                    AND receipt_purchase.vendor_id = ledger.vendor_id
                  LEFT JOIN supplier_returns supplier_return ON ledger.reference_type = 'supplier_return'
                    AND supplier_return.id = ledger.reference_id AND supplier_return.vendor_id = ledger.vendor_id
                  LEFT JOIN supplier_payments payment ON ledger.reference_type = 'supplier_payment'
                    AND payment.id = ledger.reference_id AND payment.vendor_id = ledger.vendor_id
                  WHERE ledger.vendor_id = $1
                    AND ((purchase.supplier_id = $2 AND ledger.reference_type = 'purchase_order')
                      OR (receipt_purchase.supplier_id = $2 AND ledger.reference_type = 'purchase_receipt')
                      OR (supplier_return.supplier_id = $2 AND ledger.reference_type = 'supplier_return')
                      OR (payment.supplier_id = $2 AND ledger.reference_type = 'supplier_payment'))
                  UNION ALL
                  SELECT
                    jel.id,
                    coa.code AS "accountCode",
                    jel.entry_date::text AS "entryDate",
                    CASE WHEN jel.line_memo <> '' THEN jel.line_memo ELSE je.narration END AS description,
                    jel.debit_paise AS "debitPaise",
                    jel.credit_paise AS "creditPaise",
                    COALESCE(jes.source_table, 'journal_entry') AS "referenceType",
                    COALESCE(jes.source_id, je.id) AS "referenceId",
                    je.journal_number AS "referenceNumber"
                  FROM journal_entry_lines jel
                  JOIN journal_entries je ON je.id = jel.journal_entry_id
                  JOIN chart_of_accounts coa ON coa.id = jel.account_id
                  LEFT JOIN journal_entry_sources jes ON jes.journal_entry_id = je.id
                  WHERE je.entity_scope = 'vendor'
                    AND je.vendor_id = $1
                    AND je.status IN ('posted', 'reversed')
                    AND jel.party_type = 'supplier'
                    AND jel.party_id = $2
                    AND coa.code = '2011'
                ) combined
                ORDER BY "entryDate"::date DESC, id DESC
                LIMIT 100
              `,
              [vendorId, supplierId],
            ),
          ]);

          const totalPurchases = Number(purchaseCount?.count ?? 0);
          return {
            supplier,
            summary: summary ?? {
              purchaseCount: 0,
              grossPurchasePaise: 0,
              returnCount: 0,
              returnPaise: 0,
              payablePaise: 0,
              unpaidPurchaseCount: 0,
              lastPurchaseDate: null,
            },
            purchases: purchaseResult.rows,
            ledger: ledgerResult.rows,
            pagination: {
              page: history.page,
              pageSize: history.pageSize,
              total: totalPurchases,
              totalPages: Math.max(1, Math.ceil(totalPurchases / history.pageSize)),
            },
            balanceBasis: "recorded_supplier_ledger",
          };
        }, { isolationLevel: "repeatable_read", readOnly: true });
      }

      const db = conn;
      const supplier = await db.prepare(`
        SELECT id, business_name AS businessName, contact_name AS contactName,
          phone, email, address, gst_number AS gstNumber,
          drug_licence_number AS drugLicenceNumber, status,
          created_at AS createdAt, updated_at AS updatedAt
        FROM suppliers WHERE id = ? AND vendor_id = ? LIMIT 1
      `).bind(supplierId, vendorId).first<SupplierDetailRow>();
      if (!supplier) return null;

      const [summary, purchaseCount, purchaseResult, ledgerResult] = await Promise.all([
        db.prepare(`
          SELECT
            (SELECT COUNT(*) FROM purchase_orders purchase
              WHERE purchase.vendor_id = ? AND purchase.supplier_id = ?
                AND purchase.status IN ('partially_received', 'received', 'posted')) AS purchaseCount,
            COALESCE((SELECT SUM(purchase.total_paise) FROM purchase_orders purchase
              WHERE purchase.vendor_id = ? AND purchase.supplier_id = ?
                AND purchase.status IN ('partially_received', 'received', 'posted')), 0) AS grossPurchasePaise,
            (SELECT COUNT(*) FROM supplier_returns supplier_return
              WHERE supplier_return.vendor_id = ? AND supplier_return.supplier_id = ?
                AND supplier_return.status = 'completed') AS returnCount,
            COALESCE((SELECT SUM(supplier_return.total_paise) FROM supplier_returns supplier_return
              WHERE supplier_return.vendor_id = ? AND supplier_return.supplier_id = ?
                AND supplier_return.status = 'completed'), 0) AS returnPaise,
            COALESCE((SELECT SUM(ledger.credit_paise - ledger.debit_paise)
              FROM ledger_entries ledger
              JOIN purchase_orders purchase ON purchase.id = ledger.reference_id
              WHERE ledger.vendor_id = ? AND ledger.reference_type = 'purchase_order'
                AND purchase.vendor_id = ? AND purchase.supplier_id = ?
                AND ledger.account_code IN ('ACCOUNTS_PAYABLE', 'SUPPLIER_PAYABLE')), 0)
            + COALESCE((SELECT SUM(ledger.credit_paise - ledger.debit_paise)
              FROM ledger_entries ledger
              JOIN purchase_receipts receipt ON receipt.id = ledger.reference_id
              JOIN purchase_orders purchase ON purchase.id = receipt.purchase_order_id
              WHERE ledger.vendor_id = ? AND ledger.reference_type = 'purchase_receipt'
                AND receipt.vendor_id = ? AND purchase.vendor_id = ? AND purchase.supplier_id = ?
                AND ledger.account_code IN ('ACCOUNTS_PAYABLE', 'SUPPLIER_PAYABLE')), 0)
            + COALESCE((SELECT SUM(ledger.credit_paise - ledger.debit_paise)
              FROM ledger_entries ledger
              JOIN supplier_returns supplier_return ON supplier_return.id = ledger.reference_id
              WHERE ledger.vendor_id = ? AND ledger.reference_type = 'supplier_return'
                AND supplier_return.vendor_id = ? AND supplier_return.supplier_id = ?
                AND ledger.account_code IN ('ACCOUNTS_PAYABLE', 'SUPPLIER_PAYABLE')), 0)
            + COALESCE((SELECT SUM(ledger.credit_paise - ledger.debit_paise)
              FROM ledger_entries ledger
              JOIN supplier_payments payment ON payment.id = ledger.reference_id
              WHERE ledger.vendor_id = ? AND ledger.reference_type = 'supplier_payment'
                AND payment.vendor_id = ? AND payment.supplier_id = ?
                AND ledger.account_code IN ('ACCOUNTS_PAYABLE', 'SUPPLIER_PAYABLE')), 0)
            + COALESCE((SELECT SUM(jel.credit_paise - jel.debit_paise)
              FROM journal_entry_lines jel
              JOIN journal_entries je ON je.id = jel.journal_entry_id
              JOIN chart_of_accounts coa ON coa.id = jel.account_id
              WHERE je.entity_scope = 'vendor'
                AND je.vendor_id = ?
                AND je.status IN ('posted', 'reversed')
                AND jel.party_type = 'supplier'
                AND jel.party_id = ?
                AND coa.code = '2011'), 0) AS payablePaise,
            (SELECT COUNT(*) FROM purchase_orders purchase
              WHERE purchase.vendor_id = ? AND purchase.supplier_id = ?
                AND purchase.status IN ('partially_received', 'received', 'posted') AND purchase.payment_status <> 'paid') AS unpaidPurchaseCount,
            (SELECT MAX(purchase.invoice_date) FROM purchase_orders purchase
              WHERE purchase.vendor_id = ? AND purchase.supplier_id = ?
                AND purchase.status IN ('partially_received', 'received', 'posted')) AS lastPurchaseDate
        `).bind(
          vendorId, supplierId,
          vendorId, supplierId,
          vendorId, supplierId,
          vendorId, supplierId,
          vendorId, vendorId, supplierId,
          vendorId, vendorId, vendorId, supplierId,
          vendorId, vendorId, supplierId,
          vendorId, vendorId, supplierId,
          vendorId, supplierId,
          vendorId, supplierId,
          vendorId, supplierId,
        ).first<SupplierFinancialSummary>(),
        db.prepare(`SELECT COUNT(*) AS count FROM purchase_orders
          WHERE vendor_id = ? AND supplier_id = ? AND status IN ('partially_received', 'received', 'posted')`)
          .bind(vendorId, supplierId).first<{ count: number }>(),
        db.prepare(`
          SELECT purchase.id, purchase.purchase_number AS purchaseNumber,
            purchase.invoice_number AS invoiceNumber, purchase.invoice_date AS invoiceDate,
            purchase.subtotal_paise AS subtotalPaise, purchase.tax_paise AS taxPaise,
            purchase.total_paise AS totalPaise, purchase.paid_paise AS paidPaise,
            purchase.payment_status AS paymentStatus,
            CASE WHEN purchase.status = 'posted' THEN 'received' ELSE purchase.status END AS status,
            purchase.posted_at AS postedAt,
            COUNT(item.id) AS lineCount,
            COALESCE(SUM(item.received_quantity + item.received_free_quantity), 0) AS unitCount,
            COALESCE(group_concat(product.name || ' · ' || item.batch_number || ' × ' || (item.received_quantity + item.received_free_quantity), ', '), '') AS itemPreview
          FROM purchase_orders purchase
          LEFT JOIN purchase_order_items item ON item.purchase_order_id = purchase.id
          LEFT JOIN products product ON product.id = item.product_id
          WHERE purchase.vendor_id = ? AND purchase.supplier_id = ?
            AND purchase.status IN ('partially_received', 'received', 'posted')
          GROUP BY purchase.id
          ORDER BY date(purchase.invoice_date) DESC, purchase.id DESC
          LIMIT ? OFFSET ?
        `).bind(vendorId, supplierId, history.pageSize, (history.page - 1) * history.pageSize).all<SupplierPurchaseRow>(),
        db.prepare(`
          SELECT id, accountCode, entryDate, description, debitPaise, creditPaise, referenceType, referenceId, referenceNumber
          FROM (
            SELECT ledger.id, ledger.account_code AS accountCode,
              ledger.entry_date AS entryDate, ledger.description,
              ledger.debit_paise AS debitPaise, ledger.credit_paise AS creditPaise,
              ledger.reference_type AS referenceType, ledger.reference_id AS referenceId,
              CASE WHEN ledger.reference_type = 'purchase_order' THEN purchase.purchase_number
                WHEN ledger.reference_type = 'purchase_receipt' THEN receipt.receipt_number
                WHEN ledger.reference_type = 'supplier_payment' THEN payment.payment_number
                ELSE supplier_return.return_number END AS referenceNumber
            FROM ledger_entries ledger
            LEFT JOIN purchase_orders purchase ON ledger.reference_type = 'purchase_order'
              AND purchase.id = ledger.reference_id AND purchase.vendor_id = ledger.vendor_id
            LEFT JOIN purchase_receipts receipt ON ledger.reference_type = 'purchase_receipt'
              AND receipt.id = ledger.reference_id AND receipt.vendor_id = ledger.vendor_id
            LEFT JOIN purchase_orders receipt_purchase ON receipt_purchase.id = receipt.purchase_order_id
              AND receipt_purchase.vendor_id = ledger.vendor_id
            LEFT JOIN supplier_returns supplier_return ON ledger.reference_type = 'supplier_return'
              AND supplier_return.id = ledger.reference_id AND supplier_return.vendor_id = ledger.vendor_id
            LEFT JOIN supplier_payments payment ON ledger.reference_type = 'supplier_payment'
              AND payment.id = ledger.reference_id AND payment.vendor_id = ledger.vendor_id
            WHERE ledger.vendor_id = ?
              AND ((purchase.supplier_id = ? AND ledger.reference_type = 'purchase_order')
                OR (receipt_purchase.supplier_id = ? AND ledger.reference_type = 'purchase_receipt')
                OR (supplier_return.supplier_id = ? AND ledger.reference_type = 'supplier_return')
                OR (payment.supplier_id = ? AND ledger.reference_type = 'supplier_payment'))
            UNION ALL
            SELECT jel.id, coa.code AS accountCode,
              jel.entry_date AS entryDate,
              CASE WHEN jel.line_memo <> '' THEN jel.line_memo ELSE je.narration END AS description,
              jel.debit_paise AS debitPaise, jel.credit_paise AS creditPaise,
              COALESCE(jes.source_table, 'journal_entry') AS referenceType,
              COALESCE(jes.source_id, je.id) AS referenceId,
              je.journal_number AS referenceNumber
            FROM journal_entry_lines jel
            JOIN journal_entries je ON je.id = jel.journal_entry_id
            JOIN chart_of_accounts coa ON coa.id = jel.account_id
            LEFT JOIN journal_entry_sources jes ON jes.journal_entry_id = je.id
            WHERE je.entity_scope = 'vendor'
              AND je.vendor_id = ?
              AND je.status IN ('posted', 'reversed')
              AND jel.party_type = 'supplier'
              AND jel.party_id = ?
              AND coa.code = '2011'
          )
          ORDER BY date(entryDate) DESC, id DESC
          LIMIT 100
        `).bind(vendorId, supplierId, supplierId, supplierId, supplierId, vendorId, supplierId).all<SupplierLedgerRow>(),
      ]);

      const totalPurchases = Number(purchaseCount?.count ?? 0);
      return {
        supplier,
        summary: summary ?? {
          purchaseCount: 0,
          grossPurchasePaise: 0,
          returnCount: 0,
          returnPaise: 0,
          payablePaise: 0,
          unpaidPurchaseCount: 0,
          lastPurchaseDate: null,
        },
        purchases: purchaseResult.results,
        ledger: ledgerResult.results,
        pagination: {
          page: history.page,
          pageSize: history.pageSize,
          total: totalPurchases,
          totalPages: Math.max(1, Math.ceil(totalPurchases / history.pageSize)),
        },
        balanceBasis: "recorded_supplier_ledger",
      };
    });

    if (!payload) return Response.json({ error: "Supplier not found" }, { status: 404 });
    return Response.json(payload, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}

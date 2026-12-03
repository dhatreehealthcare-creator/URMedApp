import type { DbClient, DbTransaction } from "../../../../db/client";
import { withDomainDb } from "../../../../db/runtime";
import { errorResponse } from "../../../../lib/auth-server";
import { nextPurchaseStatuses, type StoredPurchaseStatus } from "../../../../lib/purchase-status";
import { PurchaseTransitionError, receivePurchaseOrder, transitionPurchaseOrder } from "../../../../lib/purchase-lifecycle";
import { requireVendorPermission } from "../../../../lib/vendor-access";

function isPgClient(value: D1Database | DbClient | DbTransaction): value is DbClient | DbTransaction {
  return Boolean(value && typeof value === "object" && "engine" in value && value.engine === "postgres");
}

type PurchaseDetailRow = {
  id: number;
  purchaseNumber: string;
  supplierId: number;
  supplierName: string;
  invoiceNumber: string;
  invoiceDate: string;
  subtotalPaise: number;
  taxPaise: number;
  totalPaise: number;
  paymentStatus: string;
  status: string;
  createdAt: string;
  approvedAt: string | null;
  postedAt: string | null;
  cancelledAt: string | null;
  cancellationReason: string;
};

async function loadPurchase(database: D1Database | DbClient | DbTransaction, vendorId: number, purchaseOrderId: number) {
  if (isPgClient(database)) {
    const runRead = async (tx: DbClient | DbTransaction) => {
      const purchase = await tx.queryOne<PurchaseDetailRow>(
        `
          SELECT
            purchase.id,
            purchase.purchase_number AS "purchaseNumber",
            purchase.supplier_id AS "supplierId",
            supplier.business_name AS "supplierName",
            purchase.invoice_number AS "invoiceNumber",
            purchase.invoice_date AS "invoiceDate",
            purchase.subtotal_paise AS "subtotalPaise",
            purchase.tax_paise AS "taxPaise",
            purchase.total_paise AS "totalPaise",
            purchase.payment_status AS "paymentStatus",
            CASE
              WHEN purchase.status = 'posted' THEN 'received'
              WHEN purchase.status = 'posting' THEN 'draft'
              ELSE purchase.status
            END AS status,
            purchase.created_at AS "createdAt",
            purchase.approved_at AS "approvedAt",
            purchase.posted_at AS "postedAt",
            purchase.cancelled_at AS "cancelledAt",
            purchase.cancellation_reason AS "cancellationReason"
          FROM purchase_orders purchase
          JOIN suppliers supplier ON supplier.id = purchase.supplier_id
          WHERE purchase.id = $1 AND purchase.vendor_id = $2 AND supplier.vendor_id = $2
          LIMIT 1
        `,
        [purchaseOrderId, vendorId],
      );
      if (!purchase) return null;

      const [items, receipts] = await Promise.all([
        tx.query(
          `
            SELECT
              item.id,
              item.product_id AS "productId",
              product.name AS "productName",
              item.inventory_id AS "inventoryId",
              item.batch_number AS "batchNumber",
              item.expiry_date AS "expiryDate",
              item.manufacturing_date AS "manufacturingDate",
              item.dosage,
              item.quantity::int,
              item.free_quantity::int AS "freeQuantity",
              item.received_quantity::int AS "receivedQuantity",
              item.received_free_quantity::int AS "receivedFreeQuantity",
              item.purchase_price_paise AS "purchasePricePaise",
              item.sale_price_paise AS "salePricePaise",
              item.mrp_paise AS "mrpPaise",
              item.gst_percent::int AS "gstPercent",
              item.taxable_paise AS "taxablePaise",
              item.tax_paise AS "taxPaise",
              item.line_total_paise AS "lineTotalPaise"
            FROM purchase_order_items item
            JOIN products product ON product.id = item.product_id
            WHERE item.purchase_order_id = $1
            ORDER BY item.id
          `,
          [purchaseOrderId],
        ),
        tx.query(
          `
            SELECT
              receipt.id,
              receipt.receipt_number AS "receiptNumber",
              receipt.received_on AS "receivedOn",
              receipt.notes,
              receipt.created_at AS "createdAt",
              actor.name AS "receivedBy",
              COALESCE(SUM(item.quantity + item.free_quantity), 0)::int AS "unitCount"
            FROM purchase_receipts receipt
            JOIN account_profiles actor ON actor.id = receipt.received_by_profile_id
            LEFT JOIN purchase_receipt_items item ON item.purchase_receipt_id = receipt.id
            WHERE receipt.purchase_order_id = $1 AND receipt.vendor_id = $2
            GROUP BY receipt.id, actor.name
            ORDER BY receipt.id DESC
          `,
          [purchaseOrderId, vendorId],
        ),
      ]);

      return {
        ...purchase,
        items: items.rows,
        receipts: receipts.rows,
        nextStatuses: nextPurchaseStatuses(purchase.status as StoredPurchaseStatus),
      };
    };
    if ("isTransaction" in database && database.isTransaction === true) {
      return runRead(database);
    }
    return database.transaction(runRead, { isolationLevel: "repeatable_read", readOnly: true });
  }

  const db = database;
  const purchase = await db.prepare(`
    SELECT purchase.id, purchase.purchase_number AS purchaseNumber,
      purchase.supplier_id AS supplierId, supplier.business_name AS supplierName,
      purchase.invoice_number AS invoiceNumber, purchase.invoice_date AS invoiceDate,
      purchase.subtotal_paise AS subtotalPaise, purchase.tax_paise AS taxPaise,
      purchase.total_paise AS totalPaise, purchase.payment_status AS paymentStatus,
      CASE WHEN purchase.status = 'posted' THEN 'received'
        WHEN purchase.status = 'posting' THEN 'draft' ELSE purchase.status END AS status,
      purchase.created_at AS createdAt, purchase.approved_at AS approvedAt,
      purchase.posted_at AS postedAt, purchase.cancelled_at AS cancelledAt,
      purchase.cancellation_reason AS cancellationReason
    FROM purchase_orders purchase JOIN suppliers supplier ON supplier.id = purchase.supplier_id
    WHERE purchase.id = ? AND purchase.vendor_id = ? AND supplier.vendor_id = ? LIMIT 1
  `).bind(purchaseOrderId, vendorId, vendorId).first<PurchaseDetailRow>();
  if (!purchase) return null;
  const [items, receipts] = await Promise.all([
    db.prepare(`
      SELECT item.id, item.product_id AS productId, product.name AS productName,
        item.inventory_id AS inventoryId, item.batch_number AS batchNumber,
        item.expiry_date AS expiryDate, item.manufacturing_date AS manufacturingDate,
        item.dosage, item.quantity, item.free_quantity AS freeQuantity,
        item.received_quantity AS receivedQuantity,
        item.received_free_quantity AS receivedFreeQuantity,
        item.purchase_price_paise AS purchasePricePaise,
        item.sale_price_paise AS salePricePaise, item.mrp_paise AS mrpPaise,
        item.gst_percent AS gstPercent, item.taxable_paise AS taxablePaise,
        item.tax_paise AS taxPaise, item.line_total_paise AS lineTotalPaise
      FROM purchase_order_items item JOIN products product ON product.id = item.product_id
      WHERE item.purchase_order_id = ? ORDER BY item.id
    `).bind(purchaseOrderId).all(),
    db.prepare(`
      SELECT receipt.id, receipt.receipt_number AS receiptNumber,
        receipt.received_on AS receivedOn, receipt.notes, receipt.created_at AS createdAt,
        actor.name AS receivedBy,
        COALESCE(SUM(item.quantity + item.free_quantity), 0) AS unitCount
      FROM purchase_receipts receipt
      JOIN account_profiles actor ON actor.id = receipt.received_by_profile_id
      LEFT JOIN purchase_receipt_items item ON item.purchase_receipt_id = receipt.id
      WHERE receipt.purchase_order_id = ? AND receipt.vendor_id = ?
      GROUP BY receipt.id ORDER BY receipt.id DESC
    `).bind(purchaseOrderId, vendorId).all(),
  ]);
  return { ...purchase, items: items.results, receipts: receipts.results, nextStatuses: nextPurchaseStatuses(purchase.status as StoredPurchaseStatus) };
}

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { vendorId } = await requireVendorPermission(request, "purchase.write");
    const purchaseOrderId = Number((await context.params).id);
    if (!Number.isInteger(purchaseOrderId) || purchaseOrderId < 1) return Response.json({ error: "Purchase order is invalid" }, { status: 400 });
    const purchase = await withDomainDb((conn) => loadPurchase(conn, vendorId, purchaseOrderId));
    if (!purchase) return Response.json({ error: "Purchase order not found" }, { status: 404 });
    return Response.json({ purchase }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { profile, vendorId } = await requireVendorPermission(request, "purchase.write");
    const purchaseOrderId = Number((await context.params).id);
    const body = await request.json() as Record<string, unknown>;
    const action = String(body.action ?? "");
    const requestId = request.headers.get("cf-ray") ?? "";

    const purchase = await withDomainDb(async (conn) => {
      if (action === "approve" || action === "cancel") {
        await transitionPurchaseOrder({
          db: conn,
          vendorId,
          actorProfileId: profile.id,
          purchaseOrderId,
          action,
          reason: String(body.reason ?? ""),
          requestId,
        });
      } else if (action === "receive") {
        await receivePurchaseOrder({
          db: conn,
          vendorId,
          actorProfileId: profile.id,
          purchaseOrderId,
          receivedOn: String(body.receivedOn ?? ""),
          notes: String(body.notes ?? ""),
          idempotencyKey: body.idempotencyKey ? String(body.idempotencyKey) : (request.headers.get("idempotency-key") ?? undefined),
          items: Array.isArray(body.items) ? body.items.map((item) => {
            const value = item as Record<string, unknown>;
            return {
              purchaseOrderItemId: Number(value.purchaseOrderItemId),
              quantity: Number(value.quantity),
              freeQuantity: Number(value.freeQuantity ?? 0),
            };
          }) : [],
          requestId,
        });
      } else {
        return null;
      }
      return loadPurchase(conn, vendorId, purchaseOrderId);
    });

    if (action !== "approve" && action !== "cancel" && action !== "receive") {
      return Response.json({ error: "Purchase lifecycle action is invalid" }, { status: 400 });
    }
    return Response.json({ updated: true, purchase });
  } catch (error) {
    if (error instanceof PurchaseTransitionError) return Response.json({ error: error.message }, { status: error.status });
    return errorResponse(error);
  }
}

import type { DbClient, DbTransaction } from "../../../db/client";
import { withDomainDb } from "../../../db/runtime";
import { appendAuditEvent, appendAuditEventInTransaction } from "../../../lib/audit";
import { errorResponse } from "../../../lib/auth-server";
import { istDateString } from "../../../lib/date-controls";
import { GlDomainError } from "../../../lib/gl-shared";
import { asPositiveInteger, rupeesToPaise } from "../../../lib/money";
import { resolveProcurementTaxContext, splitTaxPaiseBySupplyType } from "../../../lib/procurement-gst";
import { calculatePurchaseLineAmounts, hasConflictingPurchaseBatch, isDuplicateSupplierInvoiceError } from "../../../lib/purchase-conflicts";
import { LEGACY_RECEIVED_PURCHASE_STATUS, PURCHASE_STATUS } from "../../../lib/purchase-status";
import { PurchaseTransitionError, receivePurchaseOrder, transitionPurchaseOrder } from "../../../lib/purchase-lifecycle";
import { requireVendorPermission } from "../../../lib/vendor-access";
import { resolveVendorBranchContext } from "../../../lib/vendor-branches";

function isPgClient(value: D1Database | DbClient | DbTransaction): value is DbClient | DbTransaction {
  return Boolean(value && typeof value === "object" && "engine" in value && value.engine === "postgres");
}

const gstRates = new Set([0, 5, 12, 18, 28]);

function clean(value: unknown, maximum: number) {
  return String(value ?? "").trim().slice(0, maximum);
}

function isoDate(value: unknown, label: string, required = true) {
  const date = clean(value, 10);
  if (!date && !required) return null;
  const parsed = new Date(`${date}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== date) throw new Response(`${label} is invalid`, { status: 400 });
  return date;
}

type PurchaseInput = {
  legacyId: number;
  productId: number;
  productName: string;
  batchNumber: string;
  expiryDate: string;
  manufacturingDate: string | null;
  dosage: string;
  quantity: number;
  freeQuantity: number;
  orderedPackCount: number;
  unitsPerPack: number;
  packLabel: string;
  discountPaise: number;
  purchasePricePaise: number;
  salePricePaise: number;
  mrpPaise: number;
  gstPercent: number;
  taxablePaise: number;
  taxPaise: number;
  lineTotalPaise: number;
};

async function loadPurchases(database: D1Database | DbClient | DbTransaction, vendorId: number) {
  if (isPgClient(database)) {
    const runRead = async (tx: DbClient | DbTransaction) => {
      const [orders, ledger] = await Promise.all([
        tx.query(
          `
            SELECT
              po.id,
              po.purchase_number AS "purchaseNumber",
              po.invoice_number AS "invoiceNumber",
              po.invoice_date AS "invoiceDate",
              po.subtotal_paise AS "subtotalPaise",
              po.tax_paise AS "taxPaise",
              po.total_paise AS "totalPaise",
              po.payment_status AS "paymentStatus",
              CASE
                WHEN po.status = $1 THEN $2
                WHEN po.status = 'posting' THEN 'draft'
                ELSE po.status
              END AS status,
              po.posted_at AS "postedAt",
              s.business_name AS "supplierName",
              COUNT(poi.id)::int AS "lineCount",
              COALESCE(SUM(poi.received_quantity + poi.received_free_quantity), 0)::int AS "receivedUnitCount",
              COALESCE(SUM(poi.quantity + poi.free_quantity), 0)::int AS "orderedUnitCount"
            FROM purchase_orders po
            JOIN suppliers s ON s.id = po.supplier_id
            LEFT JOIN purchase_order_items poi ON poi.purchase_order_id = po.id
            WHERE po.vendor_id = $3
            GROUP BY po.id, s.business_name
            ORDER BY po.invoice_date DESC, po.id DESC
            LIMIT 100
          `,
          [LEGACY_RECEIVED_PURCHASE_STATUS, PURCHASE_STATUS.RECEIVED, vendorId],
        ),
        tx.query(
          `
            SELECT
              id,
              account_code AS "accountCode",
              entry_date AS "entryDate",
              description,
              debit_paise AS "debitPaise",
              credit_paise AS "creditPaise",
              reference_type AS "referenceType",
              reference_id AS "referenceId"
            FROM ledger_entries
            WHERE vendor_id = $1 AND reference_type IN ('purchase_order', 'purchase_receipt')
            ORDER BY entry_date DESC, id DESC
            LIMIT 200
          `,
          [vendorId],
        ),
      ]);
      return { purchases: orders.rows, ledger: ledger.rows };
    };
    if ("isTransaction" in database && database.isTransaction === true) {
      return runRead(database);
    }
    return database.transaction(runRead, { isolationLevel: "repeatable_read", readOnly: true });
  }

  const db = database;
  const [orders, ledger] = await db.batch([
    db.prepare(`
      SELECT po.id, po.purchase_number AS purchaseNumber, po.invoice_number AS invoiceNumber,
        po.invoice_date AS invoiceDate, po.subtotal_paise AS subtotalPaise, po.tax_paise AS taxPaise,
        po.total_paise AS totalPaise, po.payment_status AS paymentStatus,
        CASE WHEN po.status = ? THEN ? WHEN po.status = 'posting' THEN 'draft' ELSE po.status END AS status,
        po.posted_at AS postedAt, s.business_name AS supplierName, COUNT(poi.id) AS lineCount,
        COALESCE(SUM(poi.received_quantity + poi.received_free_quantity), 0) AS receivedUnitCount,
        COALESCE(SUM(poi.quantity + poi.free_quantity), 0) AS orderedUnitCount
      FROM purchase_orders po JOIN suppliers s ON s.id = po.supplier_id
      LEFT JOIN purchase_order_items poi ON poi.purchase_order_id = po.id
      WHERE po.vendor_id = ? GROUP BY po.id, s.business_name ORDER BY po.invoice_date DESC, po.id DESC LIMIT 100
    `).bind(LEGACY_RECEIVED_PURCHASE_STATUS, PURCHASE_STATUS.RECEIVED, vendorId),
    db.prepare(`
      SELECT id, account_code AS accountCode, entry_date AS entryDate, description,
        debit_paise AS debitPaise, credit_paise AS creditPaise,
        reference_type AS referenceType, reference_id AS referenceId
      FROM ledger_entries WHERE vendor_id = ? AND reference_type IN ('purchase_order', 'purchase_receipt')
      ORDER BY entry_date DESC, id DESC LIMIT 200
    `).bind(vendorId),
  ]);
  return { purchases: orders.results, ledger: ledger.results };
}

export async function GET(request: Request) {
  try {
    const { vendorId } = await requireVendorPermission(request, "purchase.write");
    const purchases = await withDomainDb((conn) => loadPurchases(conn, vendorId));
    return Response.json(purchases, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const { profile, vendorId } = await requireVendorPermission(request, "purchase.write");
    const body = await request.json() as Record<string, unknown>;
    const workflow = body.workflow === "draft" ? "draft" : "immediate_receipt";
    const supplierId = asPositiveInteger(body.supplierId, "Supplier", 1000000000);
    const invoiceNumber = clean(body.invoiceNumber, 100).toUpperCase();
    const invoiceDate = isoDate(body.invoiceDate, "Invoice date")!;
    const requestedBranchId = body.branchId ? Number(body.branchId) : null;
    const sourceDocumentId = body.sourceDocumentId ? asPositiveInteger(body.sourceDocumentId, "PO document", 1000000000) : null;
    const ocrExtractedJson = typeof body.ocrExtractedJson === "string" ? body.ocrExtractedJson.slice(0, 12000) : "";
    const today = istDateString();
    const rawItems = Array.isArray(body.items) ? body.items as Array<Record<string, unknown>> : [];
    if (!invoiceNumber) return Response.json({ error: "Invoice number is required" }, { status: 400 });
    if (invoiceDate > today) return Response.json({ error: "Invoice date cannot be in the future" }, { status: 400 });
    if (rawItems.length < 1 || rawItems.length > 30) return Response.json({ error: "A purchase must contain between 1 and 30 product rows" }, { status: 400 });

    const requestId = request.headers.get("cf-ray") ?? "";

    const response = await withDomainDb(async (conn) => {
      const branchCtx = await resolveVendorBranchContext(conn, {
        vendorId,
        actorProfileId: profile.id,
        requestedBranchId,
      });
      const branchId = branchCtx.activeBranchId;
      if (isPgClient(conn)) {
        return conn.transaction(async (tx) => {
          if (sourceDocumentId) {
            const doc = await tx.queryOne<{ id: number }>(
              `SELECT id FROM stored_documents WHERE id = $1 AND vendor_id = $2 AND purpose = 'purchase_order_document' AND status = 'active' LIMIT 1`,
              [sourceDocumentId, vendorId],
            );
            if (!doc) return Response.json({ error: "Purchase order document not found for this pharmacy" }, { status: 400 });
          }
          const [supplier, vendor] = await Promise.all([
            tx.queryOne<{ id: number; businessName: string; gstNumber: string }>(
              `SELECT id, business_name AS "businessName", COALESCE(gst_number, '') AS "gstNumber"
               FROM suppliers WHERE id = $1 AND vendor_id = $2 AND status = 'active' LIMIT 1`,
              [supplierId, vendorId],
            ),
            tx.queryOne<{ gstNumber: string }>(
              `SELECT COALESCE(gst_number, '') AS "gstNumber" FROM vendors WHERE id = $1 LIMIT 1`,
              [vendorId],
            ),
          ]);
          if (!supplier) return Response.json({ error: "Choose an active supplier belonging to this pharmacy" }, { status: 400 });

          const duplicate = await tx.queryOne<{ id: number }>(
            `SELECT id FROM purchase_orders
             WHERE vendor_id = $1 AND supplier_id = $2 AND LOWER(invoice_number) = LOWER($3)
             LIMIT 1`,
            [vendorId, supplierId, invoiceNumber],
          );
          if (duplicate) return Response.json({ error: "This supplier invoice is already recorded" }, { status: 409 });

          const items: PurchaseInput[] = [];
          const batchKeys = new Set<string>();
          for (let index = 0; index < rawItems.length; index += 1) {
            const row = rawItems[index];
            const rowLabel = `Row ${index + 1}`;
            const legacyId = asPositiveInteger(row.legacyId, `${rowLabel} product ID`, 1000000000);
            const product = await tx.queryOne<{ id: number; name: string }>(
              `SELECT id, name FROM products WHERE legacy_id = $1 AND active = TRUE LIMIT 1`,
              [legacyId],
            );
            if (!product) return Response.json({ error: `${rowLabel}: recovered product ID was not found` }, { status: 404 });
            const batchNumber = clean(row.batchNumber, 80).toUpperCase();
            if (!batchNumber) return Response.json({ error: `${rowLabel}: batch number is required` }, { status: 400 });
            const batchKey = `${product.id}:${batchNumber}`;
            if (batchKeys.has(batchKey)) return Response.json({ error: `${rowLabel}: the same product and batch appears twice` }, { status: 400 });
            batchKeys.add(batchKey);
            const expiryDate = isoDate(row.expiryDate, `${rowLabel} expiry date`)!;
            const manufacturingDate = isoDate(row.manufacturingDate, `${rowLabel} manufacturing date`, false);
            if (manufacturingDate && manufacturingDate > expiryDate) return Response.json({ error: `${rowLabel}: expiry must be after manufacturing date` }, { status: 400 });
            if (expiryDate <= invoiceDate || expiryDate <= today) return Response.json({ error: `${rowLabel}: expired stock cannot be received` }, { status: 400 });
            if (manufacturingDate && manufacturingDate > invoiceDate) return Response.json({ error: `${rowLabel}: manufacturing date cannot be after the invoice date` }, { status: 400 });
            const existingBatch = await tx.queryOne<{ expiryDate: string | null; manufacturingDate: string | null }>(
              `SELECT expiry_date AS "expiryDate", manufacturing_date AS "manufacturingDate"
               FROM pharmacy_inventory WHERE vendor_id = $1 AND product_id = $2 AND batch_number = $3 LIMIT 1`,
              [vendorId, product.id, batchNumber],
            );
            if (existingBatch && hasConflictingPurchaseBatch(existingBatch, { expiryDate, manufacturingDate })) {
              return Response.json({ error: `${rowLabel}: this product and batch already exists with different manufacturing or expiry dates` }, { status: 409 });
            }
            const orderedPackCount = Math.max(0, Math.min(Number(row.orderedPackCount ?? 0) || 0, 100000));
            const unitsPerPack = Math.max(1, Math.min(Number(row.unitsPerPack ?? 1) || 1, 10000));
            const packLabel = clean(row.packLabel, 32);
            const discountPaise = row.discount !== undefined && row.discount !== ""
              ? Math.max(0, rupeesToPaise(row.discount, `${rowLabel} discount`))
              : Math.max(0, Math.min(Number(row.discountPaise ?? 0) || 0, 100000000));
            if (!Number.isInteger(orderedPackCount) || !Number.isInteger(unitsPerPack)) {
              return Response.json({ error: `${rowLabel}: pack count and units per pack must be integers` }, { status: 400 });
            }
            const derivedQuantity = row.quantity !== undefined && row.quantity !== ""
              ? row.quantity
              : orderedPackCount > 0
                ? orderedPackCount * unitsPerPack
                : row.quantity;
            const quantity = asPositiveInteger(derivedQuantity, `${rowLabel} quantity`, 1000000);
            const freeQuantity = Math.max(0, Math.min(Number(row.freeQuantity ?? 0) || 0, 1000000));
            if (!Number.isInteger(freeQuantity)) return Response.json({ error: `${rowLabel}: free quantity is invalid` }, { status: 400 });
            const purchasePricePaise = rupeesToPaise(row.purchasePrice, `${rowLabel} purchase price`);
            const salePricePaise = rupeesToPaise(row.salePrice, `${rowLabel} sale price`);
            const mrpPaise = rupeesToPaise(row.mrp ?? row.salePrice, `${rowLabel} MRP`);
            if (purchasePricePaise < 1 || salePricePaise < 1) return Response.json({ error: `${rowLabel}: purchase and sale prices must be more than zero` }, { status: 400 });
            if (salePricePaise > mrpPaise) return Response.json({ error: `${rowLabel}: sale price cannot exceed MRP` }, { status: 400 });
            const gstPercent = Number(row.gstPercent);
            if (!gstRates.has(gstPercent)) return Response.json({ error: `${rowLabel}: GST must be 0, 5, 12, 18 or 28 percent` }, { status: 400 });
            const amounts = calculatePurchaseLineAmounts(purchasePricePaise, quantity, gstPercent);
            items.push({
              legacyId, productId: product.id, productName: product.name, batchNumber, expiryDate, manufacturingDate,
              dosage: clean(row.dosage, 80), quantity, freeQuantity, orderedPackCount, unitsPerPack, packLabel, discountPaise,
              purchasePricePaise, salePricePaise, mrpPaise, gstPercent, ...amounts,
            });
          }

          const subtotalPaise = items.reduce((sum, item) => sum + item.taxablePaise, 0);
          const taxPaise = items.reduce((sum, item) => sum + item.taxPaise, 0);
          const totalPaise = subtotalPaise + taxPaise;
          const taxContext = resolveProcurementTaxContext({
            supplierGstin: body.supplierGstin ? String(body.supplierGstin) : supplier.gstNumber,
            vendorGstin: vendor?.gstNumber ?? "",
            placeOfSupplyStateCode: body.placeOfSupplyStateCode ? String(body.placeOfSupplyStateCode) : "",
            supplyType: body.supplyType ? String(body.supplyType) : "",
            taxPaise,
            requireForGl: false,
          });
          const itemSplits = items.map((item) => splitTaxPaiseBySupplyType(item.taxPaise, taxContext.supplyType));
          const headerCgstPaise = itemSplits.reduce((sum, split) => sum + split.cgstPaise, 0);
          const headerSgstPaise = itemSplits.reduce((sum, split) => sum + split.sgstPaise, 0);
          const headerIgstPaise = itemSplits.reduce((sum, split) => sum + split.igstPaise, 0);
          const purchaseNumber = `PO-${new Date().toISOString().slice(0, 10).replaceAll("-", "")}-${crypto.randomUUID().replaceAll("-", "").slice(0, 8).toUpperCase()}`;

          const insertedPo = await tx.queryOne<{ id: number }>(
            `
              INSERT INTO purchase_orders (
                purchase_number, vendor_id, branch_id, supplier_id, source_document_id, ocr_extracted_json,
                invoice_number, invoice_date,
                supplier_gstin, place_of_supply_state_code, supply_type,
                subtotal_paise, cgst_paise, sgst_paise, igst_paise, tax_paise, total_paise,
                payment_status, status, created_by_profile_id
              )
              VALUES ($1, $2, $3, $4, $5, $6, $7, $8::date, $9, $10, $11, $12, $13, $14, $15, $16, $17, 'unpaid', 'draft', $18)
              RETURNING id
            `,
            [
              purchaseNumber, vendorId, branchId, supplierId, sourceDocumentId, ocrExtractedJson,
              invoiceNumber, invoiceDate,
              taxContext.supplierGstin, taxContext.placeOfSupplyStateCode, taxContext.supplyType,
              subtotalPaise, headerCgstPaise, headerSgstPaise, headerIgstPaise, taxPaise, totalPaise, profile.id,
            ],
          );
          if (!insertedPo) throw new Error("Purchase order could not be created");

          const savedItems: Array<{ id: number; quantity: number; freeQuantity: number }> = [];
          for (let idx = 0; idx < items.length; idx += 1) {
            const item = items[idx];
            const split = itemSplits[idx];
            const insertedItem = await tx.queryOne<{ id: number; quantity: number; freeQuantity: number }>(
              `
                INSERT INTO purchase_order_items (
                  purchase_order_id, product_id, inventory_id, batch_number,
                  expiry_date, manufacturing_date, dosage, quantity, free_quantity,
                  ordered_pack_count, units_per_pack, pack_label, discount_paise,
                  purchase_price_paise, sale_price_paise, mrp_paise, gst_percent,
                  taxable_paise, cgst_paise, sgst_paise, igst_paise, tax_paise, line_total_paise
                )
                VALUES ($1, $2, NULL, $3, $4::date, $5::date, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22)
                RETURNING id, quantity, free_quantity AS "freeQuantity"
              `,
              [
                insertedPo.id, item.productId, item.batchNumber, item.expiryDate, item.manufacturingDate, item.dosage,
                item.quantity, item.freeQuantity, item.orderedPackCount, item.unitsPerPack, item.packLabel, item.discountPaise,
                item.purchasePricePaise, item.salePricePaise, item.mrpPaise,
                item.gstPercent, item.taxablePaise, split.cgstPaise, split.sgstPaise, split.igstPaise, item.taxPaise, item.lineTotalPaise,
              ],
            );
            if (!insertedItem) throw new Error("Purchase order item could not be created");
            savedItems.push(insertedItem);
          }

          await appendAuditEventInTransaction(tx, {
            vendorId,
            actorProfileId: profile.id,
            action: "purchase.draft_created",
            entityType: "purchase_order",
            entityId: insertedPo.id,
            after: {
              purchaseNumber,
              supplierId,
              invoiceNumber,
              invoiceDate,
              subtotalPaise,
              taxPaise,
              totalPaise,
              workflow,
              items: items.map(({ productId, productName, batchNumber, quantity, freeQuantity }) => ({
                productId,
                productName,
                batchNumber,
                quantity,
                freeQuantity,
              })),
            },
            requestId,
          });

          if (workflow === "immediate_receipt") {
            await transitionPurchaseOrder({
              db: tx,
              vendorId,
              actorProfileId: profile.id,
              purchaseOrderId: insertedPo.id,
              action: "approve",
              requestId,
            });
            await receivePurchaseOrder({
              db: tx,
              vendorId,
              actorProfileId: profile.id,
              purchaseOrderId: insertedPo.id,
              receivedOn: invoiceDate,
              notes: "Compatibility immediate receipt",
              requestId,
              items: savedItems.map((item) => ({
                purchaseOrderItemId: item.id,
                quantity: item.quantity,
                freeQuantity: item.freeQuantity,
              })),
            });
          }

          return Response.json(
            {
              saved: true,
              purchaseOrderId: insertedPo.id,
              purchaseNumber,
              status: workflow === "draft" ? PURCHASE_STATUS.DRAFT : PURCHASE_STATUS.RECEIVED,
              ...(await loadPurchases(tx, vendorId)),
            },
            { status: 201 },
          );
        });
      }

      const db = conn;
      if (sourceDocumentId) {
        const doc = await db.prepare(`SELECT id FROM stored_documents WHERE id = ? AND vendor_id = ? AND purpose = 'purchase_order_document' AND status = 'active' LIMIT 1`)
          .bind(sourceDocumentId, vendorId).first();
        if (!doc) return Response.json({ error: "Purchase order document not found for this pharmacy" }, { status: 400 });
      }
      const [supplier, vendor] = await Promise.all([
        db.prepare("SELECT id, business_name AS businessName, COALESCE(gst_number, '') AS gstNumber FROM suppliers WHERE id = ? AND vendor_id = ? AND status = 'active' LIMIT 1").bind(supplierId, vendorId).first<{ id: number; businessName: string; gstNumber: string }>(),
        db.prepare("SELECT COALESCE(gst_number, '') AS gstNumber FROM vendors WHERE id = ? LIMIT 1").bind(vendorId).first<{ gstNumber: string }>(),
      ]);
      if (!supplier) return Response.json({ error: "Choose an active supplier belonging to this pharmacy" }, { status: 400 });
      const duplicate = await db.prepare(`SELECT id FROM purchase_orders
        WHERE vendor_id = ? AND supplier_id = ? AND invoice_number = ? COLLATE NOCASE LIMIT 1`)
        .bind(vendorId, supplierId, invoiceNumber).first();
      if (duplicate) return Response.json({ error: "This supplier invoice is already recorded" }, { status: 409 });

      const items: PurchaseInput[] = [];
      const batchKeys = new Set<string>();
      for (let index = 0; index < rawItems.length; index += 1) {
        const row = rawItems[index];
        const rowLabel = `Row ${index + 1}`;
        const legacyId = asPositiveInteger(row.legacyId, `${rowLabel} product ID`, 1000000000);
        const product = await db.prepare("SELECT id, name FROM products WHERE legacy_id = ? AND active = 1 LIMIT 1").bind(legacyId).first<{ id: number; name: string }>();
        if (!product) return Response.json({ error: `${rowLabel}: recovered product ID was not found` }, { status: 404 });
        const batchNumber = clean(row.batchNumber, 80).toUpperCase();
        if (!batchNumber) return Response.json({ error: `${rowLabel}: batch number is required` }, { status: 400 });
        const batchKey = `${product.id}:${batchNumber}`;
        if (batchKeys.has(batchKey)) return Response.json({ error: `${rowLabel}: the same product and batch appears twice` }, { status: 400 });
        batchKeys.add(batchKey);
        const expiryDate = isoDate(row.expiryDate, `${rowLabel} expiry date`)!;
        const manufacturingDate = isoDate(row.manufacturingDate, `${rowLabel} manufacturing date`, false);
        if (manufacturingDate && manufacturingDate > expiryDate) return Response.json({ error: `${rowLabel}: expiry must be after manufacturing date` }, { status: 400 });
        if (expiryDate <= invoiceDate || expiryDate <= today) return Response.json({ error: `${rowLabel}: expired stock cannot be received` }, { status: 400 });
        if (manufacturingDate && manufacturingDate > invoiceDate) return Response.json({ error: `${rowLabel}: manufacturing date cannot be after the invoice date` }, { status: 400 });
        const existingBatch = await db.prepare(`SELECT expiry_date AS expiryDate, manufacturing_date AS manufacturingDate
          FROM pharmacy_inventory WHERE vendor_id = ? AND product_id = ? AND batch_number = ? LIMIT 1`)
          .bind(vendorId, product.id, batchNumber)
          .first<{ expiryDate: string | null; manufacturingDate: string | null }>();
        if (existingBatch && hasConflictingPurchaseBatch(existingBatch, { expiryDate, manufacturingDate })) {
          return Response.json({ error: `${rowLabel}: this product and batch already exists with different manufacturing or expiry dates` }, { status: 409 });
        }
        const orderedPackCount = Math.max(0, Math.min(Number(row.orderedPackCount ?? 0) || 0, 100000));
        const unitsPerPack = Math.max(1, Math.min(Number(row.unitsPerPack ?? 1) || 1, 10000));
        const packLabel = clean(row.packLabel, 32);
        const discountPaise = row.discount !== undefined && row.discount !== ""
          ? Math.max(0, rupeesToPaise(row.discount, `${rowLabel} discount`))
          : Math.max(0, Math.min(Number(row.discountPaise ?? 0) || 0, 100000000));
        if (!Number.isInteger(orderedPackCount) || !Number.isInteger(unitsPerPack)) {
          return Response.json({ error: `${rowLabel}: pack count and units per pack must be integers` }, { status: 400 });
        }
        const derivedQuantity = row.quantity !== undefined && row.quantity !== ""
          ? row.quantity
          : orderedPackCount > 0
            ? orderedPackCount * unitsPerPack
            : row.quantity;
        const quantity = asPositiveInteger(derivedQuantity, `${rowLabel} quantity`, 1000000);
        const freeQuantity = Math.max(0, Math.min(Number(row.freeQuantity ?? 0) || 0, 1000000));
        if (!Number.isInteger(freeQuantity)) return Response.json({ error: `${rowLabel}: free quantity is invalid` }, { status: 400 });
        const purchasePricePaise = rupeesToPaise(row.purchasePrice, `${rowLabel} purchase price`);
        const salePricePaise = rupeesToPaise(row.salePrice, `${rowLabel} sale price`);
        const mrpPaise = rupeesToPaise(row.mrp ?? row.salePrice, `${rowLabel} MRP`);
        if (purchasePricePaise < 1 || salePricePaise < 1) return Response.json({ error: `${rowLabel}: purchase and sale prices must be more than zero` }, { status: 400 });
        if (salePricePaise > mrpPaise) return Response.json({ error: `${rowLabel}: sale price cannot exceed MRP` }, { status: 400 });
        const gstPercent = Number(row.gstPercent);
        if (!gstRates.has(gstPercent)) return Response.json({ error: `${rowLabel}: GST must be 0, 5, 12, 18 or 28 percent` }, { status: 400 });
        const amounts = calculatePurchaseLineAmounts(purchasePricePaise, quantity, gstPercent);
        items.push({
          legacyId, productId: product.id, productName: product.name, batchNumber, expiryDate, manufacturingDate,
          dosage: clean(row.dosage, 80), quantity, freeQuantity, orderedPackCount, unitsPerPack, packLabel, discountPaise,
          purchasePricePaise, salePricePaise, mrpPaise, gstPercent, ...amounts,
        });
      }

      const subtotalPaise = items.reduce((sum, item) => sum + item.taxablePaise, 0);
      const taxPaise = items.reduce((sum, item) => sum + item.taxPaise, 0);
      const totalPaise = subtotalPaise + taxPaise;
      const taxContext = resolveProcurementTaxContext({
        supplierGstin: body.supplierGstin ? String(body.supplierGstin) : supplier.gstNumber,
        vendorGstin: vendor?.gstNumber ?? "",
        placeOfSupplyStateCode: body.placeOfSupplyStateCode ? String(body.placeOfSupplyStateCode) : "",
        supplyType: body.supplyType ? String(body.supplyType) : "",
        taxPaise,
        requireForGl: false,
      });
      const itemSplits = items.map((item) => splitTaxPaiseBySupplyType(item.taxPaise, taxContext.supplyType));
      const headerCgstPaise = itemSplits.reduce((sum, split) => sum + split.cgstPaise, 0);
      const headerSgstPaise = itemSplits.reduce((sum, split) => sum + split.sgstPaise, 0);
      const headerIgstPaise = itemSplits.reduce((sum, split) => sum + split.igstPaise, 0);
      const purchaseNumber = `PO-${new Date().toISOString().slice(0, 10).replaceAll("-", "")}-${crypto.randomUUID().replaceAll("-", "").slice(0, 8).toUpperCase()}`;
      const statements: D1PreparedStatement[] = [
        db.prepare(`INSERT INTO purchase_orders (purchase_number, vendor_id, branch_id, supplier_id, source_document_id, ocr_extracted_json, invoice_number, invoice_date,
          supplier_gstin, place_of_supply_state_code, supply_type,
          subtotal_paise, cgst_paise, sgst_paise, igst_paise, tax_paise, total_paise, payment_status, status, created_by_profile_id)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unpaid', 'draft', ?)`)
          .bind(
            purchaseNumber, vendorId, branchId, supplierId, sourceDocumentId, ocrExtractedJson, invoiceNumber, invoiceDate,
            taxContext.supplierGstin, taxContext.placeOfSupplyStateCode, taxContext.supplyType,
            subtotalPaise, headerCgstPaise, headerSgstPaise, headerIgstPaise, taxPaise, totalPaise, profile.id,
          ),
      ];
      for (let idx = 0; idx < items.length; idx += 1) {
        const item = items[idx];
        const split = itemSplits[idx];
        statements.push(db.prepare(`INSERT INTO purchase_order_items (purchase_order_id, product_id, inventory_id, batch_number,
            expiry_date, manufacturing_date, dosage, quantity, free_quantity,
            ordered_pack_count, units_per_pack, pack_label, discount_paise, purchase_price_paise,
            sale_price_paise, mrp_paise, gst_percent, taxable_paise, cgst_paise, sgst_paise, igst_paise, tax_paise, line_total_paise)
            SELECT po.id, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
            FROM purchase_orders po WHERE po.purchase_number = ?`)
          .bind(item.productId, item.batchNumber, item.expiryDate, item.manufacturingDate, item.dosage,
            item.quantity, item.freeQuantity, item.orderedPackCount, item.unitsPerPack, item.packLabel, item.discountPaise,
            item.purchasePricePaise, item.salePricePaise, item.mrpPaise,
            item.gstPercent, item.taxablePaise, split.cgstPaise, split.sgstPaise, split.igstPaise, item.taxPaise, item.lineTotalPaise, purchaseNumber));
      }
      await db.batch(statements);
      const saved = await db.prepare("SELECT id FROM purchase_orders WHERE purchase_number = ? LIMIT 1").bind(purchaseNumber).first<{ id: number }>();
      if (!saved) throw new Error("Purchase order could not be loaded");
      await appendAuditEvent({ vendorId, actorProfileId: profile.id, action: "purchase.draft_created", entityType: "purchase_order", entityId: saved.id, after: { purchaseNumber, supplierId, invoiceNumber, invoiceDate, subtotalPaise, taxPaise, totalPaise, workflow, items: items.map(({ productId, productName, batchNumber, quantity, freeQuantity }) => ({ productId, productName, batchNumber, quantity, freeQuantity })) }, requestId });
      if (workflow === "immediate_receipt") {
        await transitionPurchaseOrder({ db, vendorId, actorProfileId: profile.id, purchaseOrderId: saved.id, action: "approve", requestId });
        const savedItems = await db.prepare(`SELECT id, quantity, free_quantity AS freeQuantity
          FROM purchase_order_items WHERE purchase_order_id = ? ORDER BY id`).bind(saved.id)
          .all<{ id: number; quantity: number; freeQuantity: number }>();
        await receivePurchaseOrder({
          db, vendorId, actorProfileId: profile.id, purchaseOrderId: saved.id, receivedOn: invoiceDate,
          notes: "Compatibility immediate receipt", requestId,
          items: savedItems.results.map((item) => ({ purchaseOrderItemId: item.id, quantity: item.quantity, freeQuantity: item.freeQuantity })),
        });
      }
      return Response.json({ saved: true, purchaseOrderId: saved.id, purchaseNumber, status: workflow === "draft" ? PURCHASE_STATUS.DRAFT : PURCHASE_STATUS.RECEIVED, ...(await loadPurchases(db, vendorId)) }, { status: 201 });
    });

    return response;
  } catch (error) {
    if (error instanceof PurchaseTransitionError || error instanceof GlDomainError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    if (isDuplicateSupplierInvoiceError(error)) {
      return Response.json({ error: "This supplier invoice is already recorded" }, { status: 409 });
    }
    return errorResponse(error);
  }
}

import type { DbClient } from "../../../../db/client";
import { isPgUniqueViolation } from "../../../../db/pg-errors";
import { withDomainDb } from "../../../../db/runtime";
import { appendAuditEvent, appendAuditEventInTransaction } from "../../../../lib/audit";
import { errorResponse } from "../../../../lib/auth-server";
import {
  isPgProductDb,
  listProductMaster,
  insertPendingProduct,
  loadProductReferences,
  parseProductMasterQuery,
  parseStructuredProductInput,
  PRODUCT_VARIANT_LOCK_NAMESPACE,
  productDuplicatePredicate,
  productVariantLockKey,
  structuredLegacyFields,
  structuredProductAudit,
  vendorProductSource,
} from "../../../../lib/product-master";
import { requireVendorPermission } from "../../../../lib/vendor-access";
import { loadStrengthUnits, loadVendorStockSummary } from "../../../../lib/vendor-product-stock";

function duplicateBindings(input: ReturnType<typeof parseStructuredProductInput>) {
  return [
    input.normalizedTradeName,
    input.dosageFormId,
    input.strengthValue,
    input.strengthUnit,
    input.manufacturerId,
  ];
}

export async function GET(request: Request) {
  try {
    const { vendorId } = await requireVendorPermission(request, "product.submit");
    const url = new URL(request.url);
    const data = await withDomainDb(async (conn) => {
      const list = await listProductMaster(conn, parseProductMasterQuery(url), { role: "vendor", vendorId });
      const ids = (list.products as Array<{ id: number | string }>).map((product) => Number(product.id));
      const [vendorStock, strengthUnits] = await Promise.all([
        loadVendorStockSummary(conn, vendorId, ids),
        url.searchParams.get("units") === "1" ? loadStrengthUnits(conn) : Promise.resolve(undefined),
      ]);
      return { ...list, vendorStock, ...(strengthUnits ? { strengthUnits } : {}) };
    });
    return Response.json(data, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const { profile, vendorId } = await requireVendorPermission(request, "product.submit");
    const body = await request.json() as Record<string, unknown>;
    const input = parseStructuredProductInput(body);
    const requestId = request.headers.get("cf-ray") ?? "";

    const outcome = await withDomainDb(async (conn) => {
      if (isPgProductDb(conn)) {
        try {
          return await (conn as DbClient).transaction(async (tx) => {
            const references = await loadProductReferences(tx, input);
            const inserted = await insertPendingProduct(tx, input, references, vendorId);
            if (!inserted) {
              return { status: 409 as const, error: "This product variant already has an active or pending global record" };
            }
            await appendAuditEventInTransaction(tx, {
              vendorId,
              actorProfileId: profile.id,
              action: "product.submitted",
              entityType: "product",
              entityId: inserted.id,
              after: {
                ...structuredProductAudit(input, references),
                governanceStatus: "pending",
                active: false,
                compatibilityId: inserted.compatibilityId,
                compatibilityIdProvenance: "internal_governed_record",
              },
              requestId,
            });
            return { status: 201 as const, inserted };
          });
        } catch (error) {
          if (error instanceof Response) throw error;
          if (isPgUniqueViolation(error)) {
            return { status: 409 as const, error: "The catalogue changed while this product was submitted; review existing variants and retry" };
          }
          throw error;
        }
      }

      const db = conn as D1Database;
      const references = await loadProductReferences(db, input);
      let inserted: { id: number; compatibilityId: number } | null;
      try {
        inserted = await insertPendingProduct(db, input, references, vendorId);
      } catch (error) {
        if (error instanceof Error && /unique|constraint/i.test(error.message)) {
          return { status: 409 as const, error: "The catalogue changed while this product was submitted; review existing variants and retry" };
        }
        throw error;
      }
      if (!inserted) {
        return { status: 409 as const, error: "This product variant already has an active or pending global record" };
      }
      await appendAuditEvent({
        vendorId,
        actorProfileId: profile.id,
        action: "product.submitted",
        entityType: "product",
        entityId: inserted.id,
        after: {
          ...structuredProductAudit(input, references),
          governanceStatus: "pending",
          active: false,
          compatibilityId: inserted.compatibilityId,
          compatibilityIdProvenance: "internal_governed_record",
        },
        requestId,
      }, db);
      return { status: 201 as const, inserted };
    });

    if (outcome.status === 409) {
      return Response.json({ error: outcome.error }, { status: 409 });
    }
    return Response.json({
      saved: true,
      product: { id: outcome.inserted.id, compatibilityId: outcome.inserted.compatibilityId, governanceStatus: "pending", active: false },
      message: "Product submitted for administrator governance review",
    }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PATCH(request: Request) {
  try {
    const { profile, vendorId } = await requireVendorPermission(request, "product.submit");
    const body = await request.json() as Record<string, unknown>;
    const id = Number(body.id);
    if (!Number.isInteger(id) || id < 1) return Response.json({ error: "Product submission is invalid" }, { status: 400 });
    const source = vendorProductSource(vendorId);
    const requestId = request.headers.get("cf-ray") ?? "";
    const parsedInput = body.action === "withdraw" ? null : parseStructuredProductInput(body);

    const outcome = await withDomainDb(async (conn) => {
      if (isPgProductDb(conn)) {
        return (conn as DbClient).transaction(async (tx) => {
          if (parsedInput) {
            await tx.execute(
              "SELECT pg_advisory_xact_lock($1, hashtext($2::text))",
              [PRODUCT_VARIANT_LOCK_NAMESPACE, productVariantLockKey(parsedInput)],
            );
          }
          const before = await tx.queryOne<Record<string, unknown>>(
            `
              SELECT id, legacy_id AS "compatibilityId", generic_name AS "genericName",
                trade_name AS "tradeName", governance_status AS "governanceStatus", active
              FROM products
              WHERE id = $1 AND source = $2 AND governance_status IN ('pending', 'rejected') AND active = FALSE
              FOR UPDATE
            `,
            [id, source],
          );
          if (!before) return { status: 404 as const, error: "Product submission was not found" };

          if (body.action === "withdraw") {
            const withdrawn = await tx.queryOne<{ id: number }>(
              `
                UPDATE products
                SET governance_status = 'inactive', active = FALSE, updated_at = CURRENT_TIMESTAMP
                WHERE id = $1 AND source = $2 AND governance_status IN ('pending', 'rejected') AND active = FALSE
                RETURNING id
              `,
              [id, source],
            );
            if (!withdrawn) return { status: 409 as const, error: "Product submission changed; refresh and retry" };
            await appendAuditEventInTransaction(tx, {
              vendorId,
              actorProfileId: profile.id,
              action: "product.submission.withdrawn",
              entityType: "product",
              entityId: id,
              before,
              after: { governanceStatus: "inactive", active: false },
              requestId,
            });
            return { status: 200 as const, product: { id, governanceStatus: "inactive", active: false } };
          }

          const input = parsedInput!;
          const references = await loadProductReferences(tx, input);
          const legacy = structuredLegacyFields(input, references);
          const updated = await tx.queryOne<{ id: number }>(
            `
              UPDATE products SET
                name = $1, normalized_name = $2, composition = $3, manufacturer = $4,
                manufacturer_id = $5, dosage_form_id = $6, strength_value = $7, strength_unit = $8,
                pack_type = $9, pack_size_value = $10, pack_size_unit = $11, dispensing_uom = $12,
                normalized_generic_name = $13, normalized_trade_name = $14,
                prescription_required = $15, gst_percent = $16, hsn_code = $17, packaging = $18,
                generic_name = $19, trade_name = $20, product_information = $21, drug_schedule = $22,
                cold_chain_required = $23, governance_status = 'pending', active = FALSE, updated_at = CURRENT_TIMESTAMP
              WHERE id = $24 AND source = $25 AND governance_status IN ('pending', 'rejected') AND active = FALSE
                AND NOT EXISTS (
                  SELECT 1 FROM products candidate
                  WHERE candidate.id <> products.id
                    AND candidate.normalized_trade_name = $14
                    AND candidate.dosage_form_id = $6
                    AND candidate.strength_value = $7
                    AND candidate.strength_unit = $8
                    AND candidate.manufacturer_id = $5
                    AND candidate.governance_status IN ('pending', 'approved')
                )
              RETURNING id
            `,
            [
              legacy.name,
              legacy.normalizedName,
              legacy.composition,
              legacy.manufacturer,
              input.manufacturerId,
              input.dosageFormId,
              input.strengthValue,
              input.strengthUnit,
              input.packType,
              input.packSizeValue,
              input.packSizeUnit,
              input.dispensingUom,
              input.normalizedGenericName,
              input.normalizedTradeName,
              input.prescriptionRequired,
              input.gstPercent,
              input.hsnCode,
              legacy.packaging,
              input.genericName,
              input.tradeName,
              input.productInformation,
              input.drugSchedule,
              input.coldChainRequired,
              id,
              source,
            ],
          );
          if (!updated) {
            return { status: 409 as const, error: "This product variant conflicts with another active or pending global record" };
          }
          const after = { ...structuredProductAudit(input, references), governanceStatus: "pending", active: false };
          await appendAuditEventInTransaction(tx, {
            vendorId,
            actorProfileId: profile.id,
            action: "product.submission.updated",
            entityType: "product",
            entityId: id,
            before,
            after,
            requestId,
          });
          return { status: 200 as const, product: { id, governanceStatus: "pending", active: false } };
        });
      }

      const db = conn as D1Database;
      const before = await db.prepare(`
        SELECT id, legacy_id AS compatibilityId, generic_name AS genericName,
          trade_name AS tradeName, governance_status AS governanceStatus, active
        FROM products
        WHERE id = ? AND source = ? AND governance_status IN ('pending', 'rejected') AND active = 0
        LIMIT 1
      `).bind(id, source).first<Record<string, unknown>>();
      if (!before) return { status: 404 as const, error: "Product submission was not found" };

      if (body.action === "withdraw") {
        const result = await db.prepare(`
          UPDATE products SET governance_status = 'inactive', active = 0, updated_at = CURRENT_TIMESTAMP
          WHERE id = ? AND source = ? AND governance_status IN ('pending', 'rejected') AND active = 0
        `).bind(id, source).run();
        if (!result.meta.changes) return { status: 409 as const, error: "Product submission changed; refresh and retry" };
        await appendAuditEvent({
          vendorId,
          actorProfileId: profile.id,
          action: "product.submission.withdrawn",
          entityType: "product",
          entityId: id,
          before,
          after: { governanceStatus: "inactive", active: false },
          requestId,
        }, db);
        return { status: 200 as const, product: { id, governanceStatus: "inactive", active: false } };
      }

      const input = parsedInput!;
      const references = await loadProductReferences(db, input);
      const legacy = structuredLegacyFields(input, references);
      const result = await db.prepare(`
        UPDATE products SET
          name = ?, normalized_name = ?, composition = ?, manufacturer = ?,
          manufacturer_id = ?, dosage_form_id = ?, strength_value = ?, strength_unit = ?,
          pack_type = ?, pack_size_value = ?, pack_size_unit = ?, dispensing_uom = ?,
          normalized_generic_name = ?, normalized_trade_name = ?,
          prescription_required = ?, gst_percent = ?, hsn_code = ?, packaging = ?,
          generic_name = ?, trade_name = ?, product_information = ?, drug_schedule = ?,
          cold_chain_required = ?, governance_status = 'pending', active = 0, updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND source = ? AND governance_status IN ('pending', 'rejected') AND active = 0
          AND NOT EXISTS (
            SELECT 1 FROM products candidate
            WHERE candidate.id <> products.id AND ${productDuplicatePredicate("candidate")}
          )
      `).bind(
        legacy.name,
        legacy.normalizedName,
        legacy.composition,
        legacy.manufacturer,
        input.manufacturerId,
        input.dosageFormId,
        input.strengthValue,
        input.strengthUnit,
        input.packType,
        input.packSizeValue,
        input.packSizeUnit,
        input.dispensingUom,
        input.normalizedGenericName,
        input.normalizedTradeName,
        input.prescriptionRequired ? 1 : 0,
        input.gstPercent,
        input.hsnCode,
        legacy.packaging,
        input.genericName,
        input.tradeName,
        input.productInformation,
        input.drugSchedule,
        input.coldChainRequired ? 1 : 0,
        id,
        source,
        ...duplicateBindings(input),
      ).run();
      if (!result.meta.changes) {
        return { status: 409 as const, error: "This product variant conflicts with another active or pending global record" };
      }
      const after = { ...structuredProductAudit(input, references), governanceStatus: "pending", active: false };
      await appendAuditEvent({
        vendorId,
        actorProfileId: profile.id,
        action: "product.submission.updated",
        entityType: "product",
        entityId: id,
        before,
        after,
        requestId,
      }, db);
      return { status: 200 as const, product: { id, governanceStatus: "pending", active: false } };
    });

    if (outcome.status !== 200) {
      return Response.json({ error: outcome.error }, { status: outcome.status });
    }
    return Response.json({ saved: true, product: outcome.product }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}

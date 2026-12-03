import type { DbClient } from "../../../../db/client";
import { withDomainDb } from "../../../../db/runtime";
import { requireAdminProfile } from "../../../../lib/admin-access";
import { appendAuditEvent, appendAuditEventInTransaction } from "../../../../lib/audit";
import { errorResponse } from "../../../../lib/auth-server";
import { deactivateAlternatesForProduct } from "../../../../lib/product-alternates";
import {
  cleanText,
  isPgProductDb,
  listProductMaster,
  loadProductReferences,
  parseProductMasterQuery,
  parseStructuredProductInput,
  PRODUCT_VARIANT_LOCK_NAMESPACE,
  productDuplicatePredicate,
  productVariantLockKey,
  structuredLegacyFields,
  structuredProductAudit,
} from "../../../../lib/product-master";

type GovernedProduct = Record<string, unknown> & {
  id: number;
  submittedVendorId: number | null;
  governanceStatus: string;
  active: number | boolean;
};

function duplicateBindings(input: ReturnType<typeof parseStructuredProductInput>) {
  return [input.normalizedTradeName, input.dosageFormId, input.strengthValue, input.strengthUnit, input.manufacturerId];
}

export async function GET(request: Request) {
  try {
    await requireAdminProfile(request);
    const data = await withDomainDb((conn) =>
      listProductMaster(conn, parseProductMasterQuery(new URL(request.url)), { role: "admin" }),
    );
    return Response.json(data, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PATCH(request: Request) {
  try {
    const profile = await requireAdminProfile(request);
    const body = await request.json() as Record<string, unknown>;
    const id = Number(body.id);
    const action = cleanText(body.action, 30);
    const reason = cleanText(body.reason, 500);
    if (!Number.isInteger(id) || id < 1 || !["save", "approve", "reject", "deactivate"].includes(action)) {
      return Response.json({ error: "Choose a valid product governance action" }, { status: 400 });
    }
    if (["reject", "deactivate"].includes(action) && reason.length < 5) {
      return Response.json({ error: "Add a clear governance reason" }, { status: 400 });
    }
    const requestId = request.headers.get("cf-ray") ?? "";
    const parsedSaveInput = action === "save" ? parseStructuredProductInput(body) : null;

    const outcome = await withDomainDb(async (conn) => {
      if (isPgProductDb(conn)) {
        return (conn as DbClient).transaction(async (tx) => {
          if (parsedSaveInput) {
            await tx.execute(
              "SELECT pg_advisory_xact_lock($1, hashtext($2::text))",
              [PRODUCT_VARIANT_LOCK_NAMESPACE, productVariantLockKey(parsedSaveInput)],
            );
          }
          const before = await tx.queryOne<GovernedProduct>(
            `
              SELECT p.*, p.governance_status AS "governanceStatus",
                (SELECT event.vendor_id FROM audit_events event
                  WHERE event.entity_type = 'product' AND event.entity_id = CAST(p.id AS TEXT)
                    AND event.action = 'product.submitted'
                  ORDER BY event.id LIMIT 1) AS "submittedVendorId"
              FROM products p
              WHERE p.id = $1
              FOR UPDATE
            `,
            [id],
          );
          if (!before) return { status: 404 as const, error: "Product was not found" };

          if (action === "save") {
            const input = parsedSaveInput!;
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
                  cold_chain_required = $23, updated_at = CURRENT_TIMESTAMP
                WHERE id = $24 AND NOT EXISTS (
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
              ],
            );
            if (!updated) {
              return { status: 409 as const, error: "This product conflicts with another active or pending global variant" };
            }
            const clinicalIdentityChanged =
              String(before.normalized_generic_name ?? "") !== input.normalizedGenericName
              || Number(before.dosage_form_id) !== input.dosageFormId
              || String(before.strength_value ?? "") !== input.strengthValue
              || String(before.strength_unit ?? "") !== input.strengthUnit;
            if (clinicalIdentityChanged) {
              await deactivateAlternatesForProduct(
                tx,
                id,
                profile.id,
                "Product clinical identity changed; alternate requires fresh review",
                requestId,
              );
            }
            const after = { ...structuredProductAudit(input, references), governanceStatus: before.governanceStatus, active: Boolean(before.active) };
            await appendAuditEventInTransaction(tx, {
              vendorId: before.submittedVendorId,
              actorProfileId: profile.id,
              action: "admin.product.updated",
              entityType: "product",
              entityId: id,
              before,
              after,
              requestId,
            });
            return { status: 200 as const, product: { id, governanceStatus: before.governanceStatus, active: Boolean(before.active) } };
          }

          if (action === "approve") {
            const ready = await tx.queryOne(
              `
                SELECT id FROM products product
                WHERE product.id = $1
                  AND BTRIM(product.generic_name) <> '' AND BTRIM(product.trade_name) <> ''
                  AND product.manufacturer_id IS NOT NULL AND product.dosage_form_id IS NOT NULL
                  AND product.strength_value IS NOT NULL AND product.strength_unit IS NOT NULL
                  AND product.pack_size_value IS NOT NULL AND product.pack_size_unit IS NOT NULL
                  AND BTRIM(product.dispensing_uom) <> ''
                  AND NOT EXISTS (
                    SELECT 1 FROM products candidate
                    WHERE candidate.id <> product.id
                      AND candidate.normalized_trade_name = product.normalized_trade_name
                      AND candidate.dosage_form_id = product.dosage_form_id
                      AND candidate.strength_value = product.strength_value
                      AND candidate.strength_unit = product.strength_unit
                      AND candidate.manufacturer_id = product.manufacturer_id
                      AND candidate.governance_status = 'approved' AND candidate.active = TRUE
                  )
                LIMIT 1
              `,
              [id],
            );
            if (!ready) {
              return { status: 409 as const, error: "Complete every structured field and resolve duplicate global variants before approval" };
            }
            const approved = await tx.queryOne<{ id: number }>(
              `
                UPDATE products
                SET governance_status = 'approved', active = TRUE, updated_at = CURRENT_TIMESTAMP
                WHERE id = $1 AND governance_status IN ('pending', 'rejected', 'inactive') AND active = FALSE
                RETURNING id
              `,
              [id],
            );
            if (!approved) {
              return { status: 409 as const, error: "Only an inactive pending, rejected or inactive record can be approved" };
            }
          } else if (action === "reject") {
            const rejected = await tx.queryOne<{ id: number }>(
              `
                UPDATE products
                SET governance_status = 'rejected', active = FALSE, updated_at = CURRENT_TIMESTAMP
                WHERE id = $1 AND governance_status = 'pending' AND active = FALSE
                RETURNING id
              `,
              [id],
            );
            if (!rejected) return { status: 409 as const, error: "Only a pending submission can be rejected" };
          } else {
            const stock = await tx.queryOne<{ count: number }>(
              `
                SELECT COUNT(*) AS count FROM pharmacy_inventory
                WHERE product_id = $1 AND active = TRUE AND (quantity > 0 OR reserved_quantity > 0)
              `,
              [id],
            );
            if (Number(stock?.count ?? 0) > 0) {
              return { status: 409 as const, error: "Deactivate or exhaust active inventory batches before deactivating the global product" };
            }
            const deactivated = await tx.queryOne<{ id: number }>(
              `
                UPDATE products
                SET governance_status = 'inactive', active = FALSE, updated_at = CURRENT_TIMESTAMP
                WHERE id = $1 AND governance_status = 'approved' AND active = TRUE
                RETURNING id
              `,
              [id],
            );
            if (!deactivated) return { status: 409 as const, error: "Only an active approved product can be deactivated" };
            await deactivateAlternatesForProduct(tx, id, profile.id, "Product deactivated from global catalogue", requestId);
          }

          const governanceStatus = action === "approve" ? "approved" : action === "reject" ? "rejected" : "inactive";
          const active = action === "approve";
          await appendAuditEventInTransaction(tx, {
            vendorId: before.submittedVendorId,
            actorProfileId: profile.id,
            action: `admin.product.${action}`,
            entityType: "product",
            entityId: id,
            before,
            after: { governanceStatus, active },
            reason,
            requestId,
          });
          return { status: 200 as const, product: { id, governanceStatus, active } };
        });
      }

      const db = conn as D1Database;
      const before = await db.prepare(`
        SELECT p.*, p.governance_status AS governanceStatus,
          (SELECT event.vendor_id FROM audit_events event
            WHERE event.entity_type = 'product' AND event.entity_id = CAST(p.id AS TEXT)
              AND event.action = 'product.submitted'
            ORDER BY event.id LIMIT 1) AS submittedVendorId
        FROM products p WHERE p.id = ? LIMIT 1
      `).bind(id).first<GovernedProduct>();
      if (!before) return { status: 404 as const, error: "Product was not found" };

      if (action === "save") {
        const input = parsedSaveInput!;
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
            cold_chain_required = ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ? AND NOT EXISTS (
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
          ...duplicateBindings(input),
        ).run();
        if (!result.meta.changes) return { status: 409 as const, error: "This product conflicts with another active or pending global variant" };
        const clinicalIdentityChanged =
          String(before.normalized_generic_name ?? "") !== input.normalizedGenericName
          || Number(before.dosage_form_id) !== input.dosageFormId
          || String(before.strength_value ?? "") !== input.strengthValue
          || String(before.strength_unit ?? "") !== input.strengthUnit;
        if (clinicalIdentityChanged) {
          await deactivateAlternatesForProduct(db, id, profile.id, "Product clinical identity changed; alternate requires fresh review", requestId);
        }
        const after = { ...structuredProductAudit(input, references), governanceStatus: before.governanceStatus, active: Boolean(before.active) };
        await appendAuditEvent({
          vendorId: before.submittedVendorId,
          actorProfileId: profile.id,
          action: "admin.product.updated",
          entityType: "product",
          entityId: id,
          before,
          after,
          requestId,
        }, db);
        return { status: 200 as const, product: { id, governanceStatus: before.governanceStatus, active: Boolean(before.active) } };
      }

      if (action === "approve") {
        const ready = await db.prepare(`
          SELECT id FROM products product
          WHERE product.id = ?
            AND trim(product.generic_name) <> '' AND trim(product.trade_name) <> ''
            AND product.manufacturer_id IS NOT NULL AND product.dosage_form_id IS NOT NULL
            AND product.strength_value IS NOT NULL AND product.strength_unit IS NOT NULL
            AND product.pack_size_value IS NOT NULL AND product.pack_size_unit IS NOT NULL
            AND trim(product.dispensing_uom) <> ''
            AND NOT EXISTS (
              SELECT 1 FROM products candidate
              WHERE candidate.id <> product.id
                AND candidate.normalized_trade_name = product.normalized_trade_name
                AND candidate.dosage_form_id = product.dosage_form_id
                AND candidate.strength_value = product.strength_value
                AND candidate.strength_unit = product.strength_unit
                AND candidate.manufacturer_id = product.manufacturer_id
                AND candidate.governance_status = 'approved' AND candidate.active = 1
            )
          LIMIT 1
        `).bind(id).first();
        if (!ready) return { status: 409 as const, error: "Complete every structured field and resolve duplicate global variants before approval" };
        const result = await db.prepare(`
          UPDATE products SET governance_status = 'approved', active = 1, updated_at = CURRENT_TIMESTAMP
          WHERE id = ? AND governance_status IN ('pending', 'rejected', 'inactive') AND active = 0
        `).bind(id).run();
        if (!result.meta.changes) return { status: 409 as const, error: "Only an inactive pending, rejected or inactive record can be approved" };
      } else if (action === "reject") {
        const result = await db.prepare(`
          UPDATE products SET governance_status = 'rejected', active = 0, updated_at = CURRENT_TIMESTAMP
          WHERE id = ? AND governance_status = 'pending' AND active = 0
        `).bind(id).run();
        if (!result.meta.changes) return { status: 409 as const, error: "Only a pending submission can be rejected" };
      } else {
        const stock = await db.prepare(`
          SELECT COUNT(*) AS count FROM pharmacy_inventory
          WHERE product_id = ? AND active = 1 AND (quantity > 0 OR reserved_quantity > 0)
        `).bind(id).first<{ count: number }>();
        if (Number(stock?.count ?? 0) > 0) {
          return { status: 409 as const, error: "Deactivate or exhaust active inventory batches before deactivating the global product" };
        }
        const result = await db.prepare(`
          UPDATE products SET governance_status = 'inactive', active = 0, updated_at = CURRENT_TIMESTAMP
          WHERE id = ? AND governance_status = 'approved' AND active = 1
        `).bind(id).run();
        if (!result.meta.changes) return { status: 409 as const, error: "Only an active approved product can be deactivated" };
        await deactivateAlternatesForProduct(db, id, profile.id, "Product deactivated from global catalogue", requestId);
      }

      const governanceStatus = action === "approve" ? "approved" : action === "reject" ? "rejected" : "inactive";
      const active = action === "approve";
      await appendAuditEvent({
        vendorId: before.submittedVendorId,
        actorProfileId: profile.id,
        action: `admin.product.${action}`,
        entityType: "product",
        entityId: id,
        before,
        after: { governanceStatus, active },
        reason,
        requestId,
      }, db);
      return { status: 200 as const, product: { id, governanceStatus, active } };
    });

    if (outcome.status !== 200) {
      return Response.json({ error: outcome.error }, { status: outcome.status });
    }
    return Response.json({ saved: true, product: outcome.product }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}

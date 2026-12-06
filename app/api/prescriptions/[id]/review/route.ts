import type { DbClient } from "../../../../../db/client";
import { withDomainDb } from "../../../../../db/runtime";
import { appendAuditEvent, appendAuditEventInTransaction } from "../../../../../lib/audit";
import { errorResponse } from "../../../../../lib/auth-server";
import { releaseOrderReservations } from "../../../../../lib/inventory-reservations";
import {
  detectPrescriptionCapabilities,
  getVerifiedPharmacistForProfile,
  prepareD1RejectedPrescriptionOrderStatements,
} from "../../../../../lib/prescription-management";
import { detectStockLedgerCapabilities, insertStockLedgerFromInventoryPg } from "../../../../../lib/stock-ledger";
import {
  enqueueTransactionalEmail,
  enqueueTransactionalEmailInTransaction,
  prescriptionReviewEmailDedupeKey,
} from "../../../../../lib/transactional-email-outbox";
import { requireVendorPermission } from "../../../../../lib/vendor-access";
import { queryStaffAssignedBranchId } from "../../../../../lib/vendor-branches";

type MedicineInput = { productId?: unknown; medicineText?: unknown; dosageText?: unknown; durationText?: unknown; quantityApproved?: unknown };

function isPgClient(db: D1Database | DbClient): db is DbClient {
  return "engine" in db && db.engine === "postgres";
}

function text(value: unknown, maximum: number) {
  return String(value ?? "").trim().slice(0, maximum);
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { profile, vendorId } = await requireVendorPermission(request, "prescription.review");
    const prescriptionId = Number((await context.params).id);
    const body = await request.json() as Record<string, unknown>;
    const action = text(body.action, 40) || "decide";
    const decision = text(body.decision, 40);
    const notes = text(body.notes, 1000);
    if (!Number.isInteger(prescriptionId) || prescriptionId < 1) {
      return Response.json({ error: "Prescription identifier is invalid" }, { status: 400 });
    }
    if (action !== "start_review" && !["approved", "rejected", "clarification_required"].includes(decision)) {
      return Response.json({ error: "Prescription review decision is invalid" }, { status: 400 });
    }
    if (action !== "start_review" && decision !== "approved" && notes.length < 5) {
      return Response.json({ error: "Add a clear reason for rejection or clarification" }, { status: 400 });
    }

    const medicineInputs = Array.isArray(body.items) ? body.items.slice(0, 20) as MedicineInput[] : [];
    const medicines = medicineInputs.map((item) => {
      const parsedProductId = item.productId === "" || item.productId == null ? null : Number(item.productId);
      return {
        productId: Number.isInteger(parsedProductId) && parsedProductId! > 0 ? parsedProductId : null,
        medicineText: text(item.medicineText, 180),
        dosageText: text(item.dosageText, 120),
        durationText: text(item.durationText, 120),
        quantityApproved: item.quantityApproved === "" || item.quantityApproved == null ? null : Number(item.quantityApproved),
      };
    }).filter((item) => item.medicineText || item.productId !== null);
    if (medicines.some((item) => item.quantityApproved !== null && (!Number.isInteger(item.quantityApproved) || item.quantityApproved < 0 || item.quantityApproved > 1000))) {
      return Response.json({ error: "Approved medicine quantity is invalid" }, { status: 400 });
    }

    return await withDomainDb(async (conn) => {
      const requestId = request.headers.get("cf-ray") ?? "";
      const [caps, ledgerCaps, staffBranchId] = await Promise.all([
        detectPrescriptionCapabilities(conn),
        detectStockLedgerCapabilities(conn),
        queryStaffAssignedBranchId(conn, vendorId, profile.id),
      ]);

      if (isPgClient(conn)) {
        try {
          return await conn.transaction(async (tx) => {
            const pharmacist = await getVerifiedPharmacistForProfile(tx, vendorId, profile.id);
            if (!pharmacist) {
              return Response.json({ error: "A currently verified pharmacist profile is required to review prescriptions" }, { status: 403 });
            }
            const prescription = await tx.queryOne<{
              id: number;
              status: string;
              customerProfileId: number;
              prescriptionNumber: string;
              branchId?: number | null;
              assignedPharmacistId?: number | null;
            }>(
              `
                SELECT p.id, p.status, p.customer_profile_id AS "customerProfileId",
                  p.prescription_number AS "prescriptionNumber"
                  ${caps.hasBranchId ? ', p.branch_id AS "branchId"' : ""}
                  ${caps.hasAssignedPharmacistId ? ', p.assigned_pharmacist_id AS "assignedPharmacistId"' : ""}
                FROM prescriptions p
                WHERE p.id = $1 AND p.vendor_id = $2
                LIMIT 1
                FOR UPDATE
              `,
              [prescriptionId, vendorId],
            );
            if (!prescription) return Response.json({ error: "Prescription not found" }, { status: 404 });
            if (staffBranchId !== null && caps.hasBranchId && Number(prescription.branchId ?? 0) !== staffBranchId) {
              return Response.json({ error: "You can only review prescriptions assigned to your branch" }, { status: 403 });
            }

            if (action === "start_review") {
              if (prescription.status === "under_review") {
                if (caps.hasAssignedPharmacistId && Number(prescription.assignedPharmacistId ?? 0) === pharmacist.id) {
                  return Response.json({
                    started: true,
                    alreadyClaimed: true,
                    status: "under_review",
                    pharmacist: pharmacist.fullName,
                  });
                }
                return Response.json({ error: "This prescription is already under review by another pharmacist" }, { status: 409 });
              }
              if (prescription.status !== "uploaded") {
                return Response.json({ error: "Only a pending uploaded prescription can be opened for review" }, { status: 409 });
              }
              const claimSets = ["status = 'under_review'"];
              const claimParams: unknown[] = [];
              if (caps.hasAssignedPharmacistId) {
                const idx = claimParams.push(pharmacist.id);
                claimSets.push(`assigned_pharmacist_id = $${idx}`);
              }
              if (caps.hasReviewStartedAt) {
                claimSets.push("review_started_at = COALESCE(review_started_at, CURRENT_TIMESTAMP)");
              }
              const idIdx = claimParams.push(prescriptionId);
              const claimed = await tx.execute(
                `UPDATE prescriptions SET ${claimSets.join(", ")} WHERE id = $${idIdx} AND status = 'uploaded'`,
                claimParams,
              );
              if (!claimed.rowCount) {
                return Response.json({ error: "This prescription changed state. Refresh the queue." }, { status: 409 });
              }
              await appendAuditEventInTransaction(tx, {
                vendorId,
                actorProfileId: profile.id,
                action: "prescription.review_started",
                entityType: "prescription",
                entityId: prescriptionId,
                after: { pharmacistId: pharmacist.id, status: "under_review" },
                reason: "Pharmacist claimed prescription for clinical review",
                requestId,
              });
              return Response.json({ started: true, status: "under_review", pharmacist: pharmacist.fullName });
            }

            if (!["uploaded", "under_review"].includes(prescription.status)) {
              return Response.json({ error: "Only a newly uploaded, under-review, or resubmitted prescription can be reviewed" }, { status: 409 });
            }
            if (
              prescription.status === "under_review"
              && caps.hasAssignedPharmacistId
              && prescription.assignedPharmacistId !== null
              && prescription.assignedPharmacistId !== undefined
              && Number(prescription.assignedPharmacistId) !== pharmacist.id
            ) {
              return Response.json({ error: "This prescription is locked under review by another pharmacist" }, { status: 409 });
            }

            await tx.execute(`DELETE FROM prescription_items WHERE prescription_id = $1`, [prescriptionId]);
            const reviewRow = await tx.queryOne<{ id: number }>(
              `
                INSERT INTO prescription_reviews (prescription_id, pharmacist_id, decision, notes)
                VALUES ($1, $2, $3, $4)
                RETURNING id
              `,
              [prescriptionId, Number(pharmacist.id), decision, notes],
            );
            const reviewId = Number(reviewRow?.id ?? 0);

            const updateSets = ["status = $1", "rejection_reason = $2", "reviewed_at = CURRENT_TIMESTAMP"];
            const updateParams: unknown[] = [decision, decision === "approved" ? "" : notes];
            if (caps.hasAssignedPharmacistId) {
              const pIdx = updateParams.push(pharmacist.id);
              updateSets.push(`assigned_pharmacist_id = COALESCE(assigned_pharmacist_id, $${pIdx})`);
            }
            if (caps.hasReviewStartedAt) {
              updateSets.push("review_started_at = COALESCE(review_started_at, CURRENT_TIMESTAMP)");
            }
            const whereIdIdx = updateParams.push(prescriptionId);
            const presUpdated = await tx.execute(
              `
                UPDATE prescriptions
                SET ${updateSets.join(", ")}
                WHERE id = $${whereIdIdx} AND status IN ('uploaded', 'under_review')
              `,
              updateParams,
            );
            if (!presUpdated.rowCount) {
              return Response.json({ error: "This prescription was already reviewed. Refresh the queue." }, { status: 409 });
            }

            for (const medicine of medicines) {
              let resolvedName = medicine.medicineText;
              let resolvedProductId: number | null = medicine.productId;
              if (resolvedProductId !== null) {
                const productRow = await tx.queryOne<{ id: number; name: string }>(
                  `SELECT id, name FROM products WHERE id = $1 OR legacy_id = $1 LIMIT 1`,
                  [resolvedProductId],
                );
                if (!productRow) {
                  return Response.json({ error: "Referenced prescription medicine product was not found" }, { status: 400 });
                }
                resolvedProductId = Number(productRow.id);
                if (!resolvedName) resolvedName = productRow.name;
              }
              await tx.execute(
                `
                  INSERT INTO prescription_items (prescription_id, product_id, medicine_text, dosage_text, duration_text, quantity_approved)
                  VALUES ($1, $2, $3, $4, $5, $6)
                `,
                [prescriptionId, resolvedProductId, resolvedName, medicine.dosageText, medicine.durationText, medicine.quantityApproved],
              );
            }

            const affectedOrdersRes = await tx.query<{ id: number; inventoryStatus: string }>(
              `
                SELECT id, inventory_status AS "inventoryStatus"
                FROM orders
                WHERE prescription_id = $1 AND order_status <> 'cancelled'
                ORDER BY id ASC
                FOR UPDATE
              `,
              [prescriptionId],
            );
            const affectedOrders = affectedOrdersRes.rows;

            if (decision === "approved") {
              await tx.execute(
                `
                  UPDATE orders
                  SET prescription_status = 'approved',
                      order_status = CASE WHEN payment_method = 'online' AND payment_status <> 'paid' THEN 'awaiting_payment' ELSE 'placed' END,
                      delivery_status = 'awaiting_confirmation',
                      updated_at = CURRENT_TIMESTAMP
                  WHERE prescription_id = $1 AND order_status <> 'cancelled'
                `,
                [prescriptionId],
              );
              await tx.execute(
                `
                  INSERT INTO delivery_events (order_id, status, actor_profile_id, note)
                  SELECT id, 'prescription_approved', $1, 'Prescription approved by verified pharmacist'
                  FROM orders
                  WHERE prescription_id = $2 AND order_status <> 'cancelled'
                `,
                [profile.id, prescriptionId],
              );
            } else if (decision === "clarification_required") {
              await tx.execute(
                `
                  UPDATE orders
                  SET prescription_status = 'clarification_required',
                      order_status = 'awaiting_prescription_review',
                      delivery_status = 'pharmacist_review',
                      updated_at = CURRENT_TIMESTAMP
                  WHERE prescription_id = $1 AND order_status <> 'cancelled'
                `,
                [prescriptionId],
              );
              await tx.execute(
                `
                  INSERT INTO delivery_events (order_id, status, actor_profile_id, note)
                  SELECT id, 'prescription_clarification', $1, $2
                  FROM orders
                  WHERE prescription_id = $3 AND order_status <> 'cancelled'
                `,
                [profile.id, notes, prescriptionId],
              );
            } else {
              for (const order of affectedOrders) {
                if (order.inventoryStatus === "reserved") {
                  await releaseOrderReservations({
                    db: tx,
                    orderId: Number(order.id),
                    status: "released",
                    reason: `Prescription rejected: ${notes}`.slice(0, 200),
                    actorProfileId: profile.id,
                  });
                }
              }

              // Tier A canonical ascending id lock on pharmacy_inventory for any committed-stock orders
              await tx.query(
                `
                  SELECT i.id
                  FROM pharmacy_inventory i
                  WHERE i.id IN (
                    SELECT oi.inventory_id
                    FROM order_items oi
                    JOIN orders o ON o.id = oi.order_id
                    WHERE o.prescription_id = $1 AND o.inventory_status = 'committed' AND o.order_status <> 'cancelled'
                  )
                  ORDER BY i.id ASC
                  FOR UPDATE
                `,
                [prescriptionId],
              );

              const restoreAgg = await tx.query<{
                orderId: number;
                inventoryId: number;
                vendorId: number;
                productId: number;
                restoreQty: number;
                restoreFreeQty: number;
              }>(
                `
                  SELECT o.id AS "orderId", oi.inventory_id AS "inventoryId",
                    i.vendor_id AS "vendorId", i.product_id AS "productId",
                    COALESCE(SUM(oi.quantity), 0)::bigint AS "restoreQty",
                    COALESCE(SUM(oi.free_quantity), 0)::bigint AS "restoreFreeQty"
                  FROM orders o
                  JOIN order_items oi ON oi.order_id = o.id
                  JOIN pharmacy_inventory i ON i.id = oi.inventory_id
                  WHERE o.prescription_id = $1 AND o.inventory_status = 'committed' AND o.order_status <> 'cancelled'
                  GROUP BY o.id, oi.inventory_id, i.vendor_id, i.product_id
                  ORDER BY oi.inventory_id ASC, o.id ASC
                `,
                [prescriptionId],
              );

              for (const row of restoreAgg.rows) {
                const updatedInv = await tx.queryOne<{ quantity: number; reservedQuantity: number; branchId: number | null; batchNumber: string }>(
                  `
                    UPDATE pharmacy_inventory
                    SET quantity = quantity + $1,
                        free_quantity = free_quantity + $2,
                        updated_at = CURRENT_TIMESTAMP
                    WHERE id = $3
                    RETURNING quantity, reserved_quantity AS "reservedQuantity", branch_id AS "branchId", batch_number AS "batchNumber"
                  `,
                  [row.restoreQty, row.restoreFreeQty, row.inventoryId],
                );
                if (updatedInv) {
                  if (ledgerCaps.hasGroup2Snapshots) {
                    await insertStockLedgerFromInventoryPg(tx, {
                      vendorId: row.vendorId,
                      inventoryId: row.inventoryId,
                      branchId: updatedInv.branchId,
                      productId: row.productId,
                      batchNumber: updatedInv.batchNumber,
                      movementType: "order_cancel_restore",
                      physicalDelta: Number(row.restoreQty),
                      reservedDelta: 0,
                      referenceType: "order",
                      referenceId: row.orderId,
                      reason: `Stock restored after prescription rejection: ${notes}`.slice(0, 200),
                      actorProfileId: profile.id,
                      physicalAfter: Number(updatedInv.quantity),
                      reservedAfter: Number(updatedInv.reservedQuantity),
                    });
                  } else {
                    await tx.execute(
                      `
                        INSERT INTO stock_ledger (
                          vendor_id, branch_id, inventory_id, movement_type, quantity_before, quantity_delta, balance_after,
                          batch_number, reference_type, reference_id, reason, actor_profile_id
                        )
                        VALUES ($1, $2, $3, 'prescription_reject_restore', $4, $5, $6, $7, 'order', $8, 'Stock restored after prescription rejection', $9)
                      `,
                      [row.vendorId, updatedInv.branchId, row.inventoryId, Number(updatedInv.quantity) - Number(row.restoreQty), row.restoreQty, Number(updatedInv.quantity), updatedInv.batchNumber, row.orderId, profile.id],
                    );
                  }
                }
              }

              await tx.execute(
                `
                  INSERT INTO delivery_events (order_id, status, actor_profile_id, note)
                  SELECT id, 'prescription_rejected', $1, $2
                  FROM orders
                  WHERE prescription_id = $3 AND order_status <> 'cancelled'
                `,
                [profile.id, notes, prescriptionId],
              );
              await tx.execute(
                `
                  UPDATE orders
                  SET prescription_status = 'rejected',
                      order_status = 'cancelled',
                      delivery_status = 'cancelled',
                      inventory_status = CASE WHEN inventory_status = 'committed' THEN 'released' ELSE inventory_status END,
                      updated_at = CURRENT_TIMESTAMP
                  WHERE prescription_id = $1 AND order_status <> 'cancelled'
                `,
                [prescriptionId],
              );
            }

            await appendAuditEventInTransaction(tx, {
              vendorId,
              actorProfileId: profile.id,
              action: `prescription.${decision}`,
              entityType: "prescription",
              entityId: prescriptionId,
              after: {
                decision,
                pharmacistId: pharmacist.id,
                reviewId,
                medicineCount: medicines.length,
                affectedOrderCount: affectedOrders.length,
              },
              reason: decision === "approved" ? "Pharmacist approved prescription" : `Pharmacist marked prescription ${decision}`,
              requestId,
            });
            await enqueueTransactionalEmailInTransaction(tx, {
              profileId: Number(prescription.customerProfileId),
              eventType: "prescription_reviewed",
              payload: {
                prescriptionNumber: prescription.prescriptionNumber,
                decision: decision as "approved" | "rejected" | "clarification_required",
              },
              dedupeKey: prescriptionReviewEmailDedupeKey(prescriptionId, decision, reviewId),
            });
            return Response.json({ reviewed: true, decision, reviewId, pharmacist: pharmacist.fullName });
          });
        } catch (error) {
          if (/prescription_already_reviewed/i.test(error instanceof Error ? error.message : "")) {
            return Response.json({ error: "This prescription was already reviewed. Refresh the queue." }, { status: 409 });
          }
          throw error;
        }
      }

      const db = conn as D1Database;
      const pharmacist = await getVerifiedPharmacistForProfile(db, vendorId, profile.id);
      if (!pharmacist) return Response.json({ error: "A currently verified pharmacist profile is required to review prescriptions" }, { status: 403 });
      const prescription = await db.prepare(`
        SELECT p.id, p.status, p.customer_profile_id AS customerProfileId,
          p.prescription_number AS prescriptionNumber
          ${caps.hasBranchId ? ", p.branch_id AS branchId" : ""}
          ${caps.hasAssignedPharmacistId ? ", p.assigned_pharmacist_id AS assignedPharmacistId" : ""}
        FROM prescriptions p
        WHERE p.id = ? AND p.vendor_id = ? LIMIT 1
      `).bind(prescriptionId, vendorId)
        .first<{
          id: number;
          status: string;
          customerProfileId: number;
          prescriptionNumber: string;
          branchId?: number | null;
          assignedPharmacistId?: number | null;
        }>();
      if (!prescription) return Response.json({ error: "Prescription not found" }, { status: 404 });
      if (staffBranchId !== null && caps.hasBranchId && Number(prescription.branchId ?? 0) !== staffBranchId) {
        return Response.json({ error: "You can only review prescriptions assigned to your branch" }, { status: 403 });
      }

      if (action === "start_review") {
        if (prescription.status === "under_review") {
          if (caps.hasAssignedPharmacistId && Number(prescription.assignedPharmacistId ?? 0) === pharmacist.id) {
            return Response.json({
              started: true,
              alreadyClaimed: true,
              status: "under_review",
              pharmacist: pharmacist.fullName,
            });
          }
          return Response.json({ error: "This prescription is already under review by another pharmacist" }, { status: 409 });
        }
        if (prescription.status !== "uploaded") {
          return Response.json({ error: "Only a pending uploaded prescription can be opened for review" }, { status: 409 });
        }
        const claimSets = ["status = 'under_review'"];
        const claimBinds: unknown[] = [];
        if (caps.hasAssignedPharmacistId) {
          claimSets.push("assigned_pharmacist_id = ?");
          claimBinds.push(pharmacist.id);
        }
        if (caps.hasReviewStartedAt) {
          claimSets.push("review_started_at = COALESCE(review_started_at, CURRENT_TIMESTAMP)");
        }
        claimBinds.push(prescriptionId);
        const claimed = await db
          .prepare(`UPDATE prescriptions SET ${claimSets.join(", ")} WHERE id = ? AND status = 'uploaded'`)
          .bind(...claimBinds)
          .run();
        if (!claimed.meta.changes) {
          return Response.json({ error: "This prescription changed state. Refresh the queue." }, { status: 409 });
        }
        await appendAuditEvent({
          vendorId,
          actorProfileId: profile.id,
          action: "prescription.review_started",
          entityType: "prescription",
          entityId: prescriptionId,
          after: { pharmacistId: pharmacist.id, status: "under_review" },
          reason: "Pharmacist claimed prescription for clinical review",
          requestId,
        }, db);
        return Response.json({ started: true, status: "under_review", pharmacist: pharmacist.fullName });
      }

      if (!["uploaded", "under_review"].includes(prescription.status)) {
        return Response.json({ error: "Only a newly uploaded, under-review, or resubmitted prescription can be reviewed" }, { status: 409 });
      }
      if (
        prescription.status === "under_review"
        && caps.hasAssignedPharmacistId
        && prescription.assignedPharmacistId !== null
        && prescription.assignedPharmacistId !== undefined
        && Number(prescription.assignedPharmacistId) !== pharmacist.id
      ) {
        return Response.json({ error: "This prescription is locked under review by another pharmacist" }, { status: 409 });
      }

      const d1UpdateSets = ["status = ?", "rejection_reason = ?", "reviewed_at = CURRENT_TIMESTAMP"];
      const d1UpdateBinds: unknown[] = [decision, decision === "approved" ? "" : notes];
      if (caps.hasAssignedPharmacistId) {
        d1UpdateSets.push("assigned_pharmacist_id = COALESCE(assigned_pharmacist_id, ?)");
        d1UpdateBinds.push(pharmacist.id);
      }
      if (caps.hasReviewStartedAt) {
        d1UpdateSets.push("review_started_at = COALESCE(review_started_at, CURRENT_TIMESTAMP)");
      }
      d1UpdateBinds.push(prescriptionId);

      const statements: D1PreparedStatement[] = [
        db.prepare("DELETE FROM prescription_items WHERE prescription_id = ?").bind(prescriptionId),
        db.prepare("INSERT INTO prescription_reviews (prescription_id, pharmacist_id, decision, notes) VALUES (?, ?, ?, ?)")
          .bind(prescriptionId, pharmacist.id, decision, notes),
        db.prepare(`UPDATE prescriptions SET ${d1UpdateSets.join(", ")} WHERE id = ? AND status IN ('uploaded', 'under_review')`)
          .bind(...d1UpdateBinds),
      ];
      for (const medicine of medicines) {
        let resolvedName = medicine.medicineText;
        let resolvedProductId: number | null = medicine.productId;
        if (resolvedProductId !== null) {
          const productRow = await db.prepare(`SELECT id, name FROM products WHERE id = ? OR legacy_id = ? LIMIT 1`)
            .bind(resolvedProductId, resolvedProductId).first<{ id: number; name: string }>();
          if (!productRow) {
            return Response.json({ error: "Referenced prescription medicine product was not found" }, { status: 400 });
          }
          resolvedProductId = Number(productRow.id);
          if (!resolvedName) resolvedName = productRow.name;
        }
        statements.push(db.prepare(`INSERT INTO prescription_items
        (prescription_id, product_id, medicine_text, dosage_text, duration_text, quantity_approved) VALUES (?, ?, ?, ?, ?, ?)`)
          .bind(prescriptionId, resolvedProductId, resolvedName, medicine.dosageText, medicine.durationText, medicine.quantityApproved));
      }
      let affectedOrderCount = 0;
      if (decision === "approved") {
        statements.push(
          db.prepare(`UPDATE orders SET prescription_status = 'approved',
            order_status = CASE WHEN payment_method = 'online' AND payment_status <> 'paid' THEN 'awaiting_payment' ELSE 'placed' END,
            delivery_status = 'awaiting_confirmation', updated_at = CURRENT_TIMESTAMP
            WHERE prescription_id = ? AND order_status <> 'cancelled'`).bind(prescriptionId),
          db.prepare(`INSERT INTO delivery_events (order_id, status, actor_profile_id, note)
            SELECT id, 'prescription_approved', ?, 'Prescription approved by verified pharmacist' FROM orders
            WHERE prescription_id = ? AND order_status <> 'cancelled'`).bind(profile.id, prescriptionId),
        );
      } else if (decision === "clarification_required") {
        statements.push(
          db.prepare(`UPDATE orders SET prescription_status = 'clarification_required', order_status = 'awaiting_prescription_review',
            delivery_status = 'pharmacist_review', updated_at = CURRENT_TIMESTAMP WHERE prescription_id = ? AND order_status <> 'cancelled'`).bind(prescriptionId),
          db.prepare(`INSERT INTO delivery_events (order_id, status, actor_profile_id, note)
            SELECT id, 'prescription_clarification', ?, ? FROM orders WHERE prescription_id = ? AND order_status <> 'cancelled'`)
            .bind(profile.id, notes, prescriptionId),
        );
      } else {
        const rejectionPlan = await prepareD1RejectedPrescriptionOrderStatements(db, {
          prescriptionId,
          pharmacistProfileId: profile.id,
          reason: notes,
          ledgerCaps,
        });
        affectedOrderCount = rejectionPlan.affectedOrderIds.length;
        statements.push(...rejectionPlan.statements);
      }
      let batchResults: D1Result[];
      try {
        batchResults = await db.batch(statements);
      } catch (error) {
        if (/prescription_already_reviewed/i.test(error instanceof Error ? error.message : "")) {
          return Response.json({ error: "This prescription was already reviewed. Refresh the queue." }, { status: 409 });
        }
        throw error;
      }
      if (!batchResults[2]?.meta?.changes) {
        return Response.json({ error: "This prescription was already reviewed. Refresh the queue." }, { status: 409 });
      }
      const insertedReviewId = Number(batchResults[1]?.meta?.last_row_id ?? 0);
      const reviewId = Number.isInteger(insertedReviewId) && insertedReviewId > 0
        ? insertedReviewId
        : Number((await db.prepare("SELECT MAX(id) AS id FROM prescription_reviews WHERE prescription_id = ?")
            .bind(prescriptionId).first<{ id: number }>())?.id ?? 0);
      await appendAuditEvent({
        vendorId,
        actorProfileId: profile.id,
        action: `prescription.${decision}`,
        entityType: "prescription",
        entityId: prescriptionId,
        after: {
          decision,
          pharmacistId: pharmacist.id,
          reviewId,
          medicineCount: medicines.length,
          affectedOrderCount,
        },
        reason: decision === "approved" ? "Pharmacist approved prescription" : `Pharmacist marked prescription ${decision}`,
        requestId,
      }, db);
      await enqueueTransactionalEmail(db, {
        profileId: prescription.customerProfileId,
        eventType: "prescription_reviewed",
        payload: { prescriptionNumber: prescription.prescriptionNumber,
          decision: decision as "approved" | "rejected" | "clarification_required" },
        dedupeKey: prescriptionReviewEmailDedupeKey(prescriptionId, decision, reviewId),
      });
      return Response.json({ reviewed: true, decision, reviewId, pharmacist: pharmacist.fullName });
    });
  } catch (error) {
    return errorResponse(error);
  }
}

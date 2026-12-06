import type { DbClient } from "../../../../../db/client";
import { withDomainDb } from "../../../../../db/runtime";
import { appendAuditEvent, appendAuditEventInTransaction } from "../../../../../lib/audit";
import { errorResponse } from "../../../../../lib/auth-server";
import { prepareOrderReservationReleaseStatements, releaseOrderReservations } from "../../../../../lib/inventory-reservations";
import {
  enqueueTransactionalEmail,
  enqueueTransactionalEmailInTransaction,
  prescriptionReviewEmailDedupeKey,
} from "../../../../../lib/transactional-email-outbox";
import { requireVendorPermission } from "../../../../../lib/vendor-access";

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
    const decision = text(body.decision, 40);
    const notes = text(body.notes, 1000);
    if (!Number.isInteger(prescriptionId) || prescriptionId < 1 || !["approved", "rejected", "clarification_required"].includes(decision)) {
      return Response.json({ error: "Prescription review decision is invalid" }, { status: 400 });
    }
    if (decision !== "approved" && notes.length < 5) return Response.json({ error: "Add a clear reason for rejection or clarification" }, { status: 400 });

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
      if (isPgClient(conn)) {
        const requestId = request.headers.get("cf-ray") ?? "";
        try {
          return await conn.transaction(async (tx) => {
            const pharmacist = await tx.queryOne<{ id: number; fullName: string }>(
              `
                SELECT id, full_name AS "fullName" FROM pharmacists
                WHERE vendor_id = $1 AND profile_id = $2 AND active = TRUE AND verification_status = 'verified'
                  AND (valid_until IS NULL OR valid_until >= (NOW() AT TIME ZONE 'Asia/Kolkata')::date)
                LIMIT 1
              `,
              [vendorId, profile.id],
            );
            if (!pharmacist) {
              return Response.json({ error: "A currently verified pharmacist profile is required to review prescriptions" }, { status: 403 });
            }
            const prescription = await tx.queryOne<{
              id: number; status: string; customerProfileId: number; prescriptionNumber: string;
            }>(
              `
                SELECT p.id, p.status, p.customer_profile_id AS "customerProfileId",
                  p.prescription_number AS "prescriptionNumber"
                FROM prescriptions p
                WHERE p.id = $1 AND p.vendor_id = $2
                LIMIT 1
                FOR UPDATE
              `,
              [prescriptionId, vendorId],
            );
            if (!prescription) return Response.json({ error: "Prescription not found" }, { status: 404 });
            if (prescription.status !== "uploaded") {
              return Response.json({ error: "Only a newly uploaded or resubmitted prescription can be reviewed" }, { status: 409 });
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

            const presUpdated = await tx.execute(
              `
                UPDATE prescriptions
                SET status = $1, rejection_reason = $2, reviewed_at = CURRENT_TIMESTAMP
                WHERE id = $3 AND status = 'uploaded'
              `,
              [decision, decision === "approved" ? "" : notes, prescriptionId],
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
                    reason: "Prescription rejected",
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
                restoreQty: number;
                restoreFreeQty: number;
              }>(
                `
                  SELECT o.id AS "orderId", oi.inventory_id AS "inventoryId",
                    i.vendor_id AS "vendorId",
                    COALESCE(SUM(oi.quantity), 0)::bigint AS "restoreQty",
                    COALESCE(SUM(oi.free_quantity), 0)::bigint AS "restoreFreeQty"
                  FROM orders o
                  JOIN order_items oi ON oi.order_id = o.id
                  JOIN pharmacy_inventory i ON i.id = oi.inventory_id
                  WHERE o.prescription_id = $1 AND o.inventory_status = 'committed' AND o.order_status <> 'cancelled'
                  GROUP BY o.id, oi.inventory_id, i.vendor_id
                  ORDER BY oi.inventory_id ASC, o.id ASC
                `,
                [prescriptionId],
              );

              for (const row of restoreAgg.rows) {
                const updatedInv = await tx.queryOne<{ quantity: number; branchId: number | null; batchNumber: string }>(
                  `
                    UPDATE pharmacy_inventory
                    SET quantity = quantity + $1,
                        free_quantity = free_quantity + $2,
                        updated_at = CURRENT_TIMESTAMP
                    WHERE id = $3
                    RETURNING quantity, branch_id AS "branchId", batch_number AS "batchNumber"
                  `,
                  [row.restoreQty, row.restoreFreeQty, row.inventoryId],
                );
                if (updatedInv) {
                  await tx.execute(
                    `
                      INSERT INTO stock_ledger (
                        vendor_id, branch_id, inventory_id, movement_type, quantity_before, quantity_delta, balance_after,
                        batch_number, reference_type, reference_id, reason, actor_profile_id
                      )
                      VALUES ($1, $2, $3, 'prescription_reject_restore', $4, $5, $6, $7, 'order', $8, 'Stock restored after prescription rejection', $9)
                    `,
                    [row.vendorId, updatedInv.branchId, row.inventoryId, updatedInv.quantity - row.restoreQty, row.restoreQty, Number(updatedInv.quantity), updatedInv.batchNumber, row.orderId, profile.id],
                  );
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
              after: { decision, notes, medicines, pharmacistId: Number(pharmacist.id), reviewId },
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
            return Response.json({ reviewed: true, decision, pharmacist: pharmacist.fullName });
          });
        } catch (error) {
          if (/prescription_already_reviewed/i.test(error instanceof Error ? error.message : "")) {
            return Response.json({ error: "This prescription was already reviewed. Refresh the queue." }, { status: 409 });
          }
          throw error;
        }
      }

      const db = conn as D1Database;
      const pharmacist = await db.prepare(`SELECT id, full_name AS fullName FROM pharmacists
        WHERE vendor_id = ? AND profile_id = ? AND active = 1 AND verification_status = 'verified'
          AND (valid_until IS NULL OR valid_until >= date('now')) LIMIT 1`)
        .bind(vendorId, profile.id).first<{ id: number; fullName: string }>();
      if (!pharmacist) return Response.json({ error: "A currently verified pharmacist profile is required to review prescriptions" }, { status: 403 });
      const prescription = await db.prepare(`SELECT p.id, p.status, p.customer_profile_id AS customerProfileId,
        p.prescription_number AS prescriptionNumber
        FROM prescriptions p
        WHERE p.id = ? AND p.vendor_id = ? LIMIT 1`).bind(prescriptionId, vendorId)
        .first<{ id: number; status: string; customerProfileId: number; prescriptionNumber: string }>();
      if (!prescription) return Response.json({ error: "Prescription not found" }, { status: 404 });
      if (prescription.status !== "uploaded") return Response.json({ error: "Only a newly uploaded or resubmitted prescription can be reviewed" }, { status: 409 });

      const statements = [
        db.prepare("DELETE FROM prescription_items WHERE prescription_id = ?").bind(prescriptionId),
        db.prepare("INSERT INTO prescription_reviews (prescription_id, pharmacist_id, decision, notes) VALUES (?, ?, ?, ?)")
          .bind(prescriptionId, pharmacist.id, decision, notes),
        db.prepare(`UPDATE prescriptions SET status = ?, rejection_reason = ?, reviewed_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'uploaded'`)
          .bind(decision, decision === "approved" ? "" : notes, prescriptionId),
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
        const affectedOrders = await db.prepare(`SELECT id FROM orders WHERE prescription_id=? AND order_status<>'cancelled'`)
          .bind(prescriptionId).all<{id:number}>();
        for (const order of affectedOrders.results) statements.push(...prepareOrderReservationReleaseStatements(db, {
          orderId: order.id,
          status: "released",
          reason: "Prescription rejected",
        }));
        statements.push(
          db.prepare(`UPDATE pharmacy_inventory SET quantity = quantity + COALESCE((SELECT SUM(oi.quantity)
            FROM order_items oi JOIN orders o ON o.id = oi.order_id
            WHERE oi.inventory_id = pharmacy_inventory.id AND o.prescription_id = ?
              AND o.inventory_status='committed' AND o.order_status <> 'cancelled'), 0),
            updated_at = CURRENT_TIMESTAMP
            WHERE id IN (SELECT oi.inventory_id FROM order_items oi JOIN orders o ON o.id = oi.order_id
              WHERE o.prescription_id = ? AND o.inventory_status='committed' AND o.order_status <> 'cancelled')`).bind(prescriptionId, prescriptionId),
          db.prepare(`INSERT INTO stock_ledger (vendor_id, branch_id, inventory_id, movement_type, quantity_before, quantity_delta, balance_after,
            batch_number, reference_type, reference_id, reason, actor_profile_id)
            SELECT i.vendor_id, i.branch_id, i.id, 'prescription_reject_restore', i.quantity - SUM(oi.quantity), SUM(oi.quantity), i.quantity, i.batch_number, 'order', o.id,
              'Stock restored after prescription rejection', ?
            FROM orders o JOIN order_items oi ON oi.order_id = o.id
            JOIN pharmacy_inventory i ON i.id = oi.inventory_id
            WHERE o.prescription_id = ? AND o.inventory_status='committed' AND o.order_status <> 'cancelled'
            GROUP BY i.vendor_id, i.branch_id, i.id, i.quantity, i.batch_number, o.id`).bind(profile.id, prescriptionId),
          db.prepare(`INSERT INTO delivery_events (order_id, status, actor_profile_id, note)
            SELECT id, 'prescription_rejected', ?, ? FROM orders WHERE prescription_id = ? AND order_status <> 'cancelled'`)
            .bind(profile.id, notes, prescriptionId),
          db.prepare(`UPDATE orders SET prescription_status = 'rejected', order_status = 'cancelled', delivery_status = 'cancelled',
            updated_at = CURRENT_TIMESTAMP WHERE prescription_id = ? AND order_status <> 'cancelled'`).bind(prescriptionId),
        );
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
      const insertedReviewId = Number(batchResults[1]?.meta?.last_row_id ?? 0);
      const reviewId = Number.isInteger(insertedReviewId) && insertedReviewId > 0
        ? insertedReviewId
        : Number((await db.prepare("SELECT MAX(id) AS id FROM prescription_reviews WHERE prescription_id = ?")
            .bind(prescriptionId).first<{ id: number }>())?.id ?? 0);
      await appendAuditEvent({ vendorId, actorProfileId: profile.id, action: `prescription.${decision}`, entityType: "prescription", entityId: prescriptionId, after: { decision, notes, medicines, pharmacistId: pharmacist.id, reviewId }, requestId: request.headers.get("cf-ray") ?? "" });
      await enqueueTransactionalEmail(db, {
        profileId: prescription.customerProfileId,
        eventType: "prescription_reviewed",
        payload: { prescriptionNumber: prescription.prescriptionNumber,
          decision: decision as "approved" | "rejected" | "clarification_required" },
        dedupeKey: prescriptionReviewEmailDedupeKey(prescriptionId, decision, reviewId),
      });
      return Response.json({ reviewed: true, decision, pharmacist: pharmacist.fullName });
    });
  } catch (error) {
    return errorResponse(error);
  }
}

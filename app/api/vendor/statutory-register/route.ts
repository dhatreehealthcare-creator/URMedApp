import type { DbClient } from "../../../../db/client";
import { withDomainDb } from "../../../../db/runtime";
import { errorResponse } from "../../../../lib/auth-server";
import { requireVendorPermission } from "../../../../lib/vendor-access";

export async function GET(request: Request) {
  try {
    const { vendorId } = await requireVendorPermission(request, "prescription.review");
    const registers = await withDomainDb(async (db) => {
      if (dbHasPostgres(db)) {
        const result = await db.query(`SELECT register_type AS "registerType",
      serial_number AS "serialNumber", transaction_date AS "transactionDate",
      patient_name AS "patientName", prescriber_name AS "prescriberName",
      batch_number AS "batchNumber", quantity_supplied AS "quantitySupplied",
      retention_until AS "retentionUntil"
      FROM statutory_register_entries
      WHERE vendor_id=$1 ORDER BY transaction_date DESC, id DESC LIMIT 100`, [vendorId]);
        return result.rows;
      }
      const result = await db.prepare(`SELECT register_type AS registerType,
      serial_number AS serialNumber, transaction_date AS transactionDate,
      patient_name AS patientName, prescriber_name AS prescriberName,
      batch_number AS batchNumber, quantity_supplied AS quantitySupplied,
      retention_until AS retentionUntil
      FROM statutory_register_entries
      WHERE vendor_id=? ORDER BY transaction_date DESC, id DESC LIMIT 100`)
      .bind(vendorId).all();
      return result.results;
    });
    return Response.json({ registers }, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    return errorResponse(error);
  }
}

function dbHasPostgres(db: D1Database | DbClient): db is DbClient {
  return "engine" in db && db.engine === "postgres";
}

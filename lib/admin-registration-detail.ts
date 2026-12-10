import type { DbClient } from "../db/client.ts";
import { listAdminRegistrations } from "./admin-registrations.ts";

/**
 * One registration for the admin details panel. Read-only: decisions go through
 * the existing licence and pharmacist review (POST /api/admin/vendor-compliance).
 * Bank details are not included.
 */
type Database = D1Database | DbClient;
type Row = Record<string, unknown>;
const isPg = (db: Database): db is DbClient => "engine" in db && db.engine === "postgres";

async function run(db: Database, sql: string, params: unknown[]): Promise<Row[]> {
  if (isPg(db)) {
    let index = 0;
    return (await db.query<Row>(sql.replace(/\?/g, () => `$${++index}`), params)).rows;
  }
  return (await db.prepare(sql).bind(...params).all<Row>()).results;
}

const text = (value: unknown) => (value instanceof Date ? value.toISOString() : String(value ?? ""));
const day = (value: unknown) => text(value).slice(0, 10);

function reasonFrom(reason: unknown, after: unknown) {
  if (reason) return String(reason);
  try { return String((JSON.parse(String(after || "{}")) as { reason?: string }).reason ?? ""); } catch { return ""; }
}

export async function loadAdminRegistrationDetail(db: Database, profileId: number) {
  const found = await listAdminRegistrations(db, new URL("https://admin.internal/?pageSize=5"), { profileId });
  const registration = found.registrations[0];
  if (!registration) return null;
  if (registration.role !== "vendor" || !registration.vendorId) return { registration, pharmacy: null, licences: [], pharmacists: [], history: [] };

  const vendorId = Number(registration.vendorId);
  const column = (name: string) => (isPg(db) ? `${name}::text` : name);
  const [vendors, licences, pharmacists, history] = await Promise.all([
    run(db, `SELECT business_name AS name, owner_name AS owner, gst_number AS gst, address AS address, home_delivery AS delivery,
        registration_status AS registration, approval_status AS approval, compliance_status AS compliance,
        ${column("registration_submitted_at")} AS submitted, suspension_reason AS suspension FROM vendors WHERE id = ?`, [vendorId]),
    run(db, `SELECT id AS id, licence_number AS number, form_type AS form, issuing_authority AS authority,
        ${column("valid_from")} AS valid_from, ${column("valid_until")} AS valid_until, verification_status AS status, document_id AS document
      FROM vendor_licences WHERE vendor_id = ? ORDER BY id DESC LIMIT 20`, [vendorId]),
    run(db, `SELECT id AS id, full_name AS name, council_name AS council, registration_number AS number,
        ${column("valid_from")} AS valid_from, ${column("valid_until")} AS valid_until, verification_status AS status, document_id AS document
      FROM pharmacists WHERE vendor_id = ? AND active = ${isPg(db) ? "TRUE" : "1"} ORDER BY id DESC LIMIT 20`, [vendorId]),
    run(db, `SELECT id AS id, action AS action, reason AS reason, after_json AS after_json, ${column("created_at")} AS created_at
      FROM audit_events WHERE vendor_id = ? AND entity_type IN ('vendor', 'vendor_licence', 'pharmacist') ORDER BY id DESC LIMIT 20`, [vendorId]),
  ]);
  const vendor = vendors[0];
  return {
    registration,
    pharmacy: vendor ? {
      businessName: text(vendor.name), ownerName: text(vendor.owner), gstNumber: text(vendor.gst), address: text(vendor.address),
      homeDelivery: Boolean(vendor.delivery), registrationStatus: text(vendor.registration), approvalStatus: text(vendor.approval),
      complianceStatus: text(vendor.compliance), submittedAt: text(vendor.submitted), suspensionReason: text(vendor.suspension),
    } : null,
    licences: licences.map((row) => ({
      id: Number(row.id), licenceNumber: text(row.number), formType: text(row.form), issuingAuthority: text(row.authority),
      validFrom: day(row.valid_from), validUntil: day(row.valid_until), verificationStatus: text(row.status), documentId: Number(row.document ?? 0),
    })),
    pharmacists: pharmacists.map((row) => ({
      id: Number(row.id), fullName: text(row.name), councilName: text(row.council), registrationNumber: text(row.number),
      validFrom: day(row.valid_from), validUntil: day(row.valid_until), verificationStatus: text(row.status), documentId: Number(row.document ?? 0),
    })),
    history: history.map((row) => ({ id: Number(row.id), action: text(row.action), reason: reasonFrom(row.reason, row.after_json), createdAt: text(row.created_at) })),
  };
}

export type AdminRegistrationDetail = NonNullable<Awaited<ReturnType<typeof loadAdminRegistrationDetail>>>;

import type { DbClient, DbQueryable } from "../../../../db/client";
import { withDomainDb } from "../../../../db/runtime";
import { appendAuditEvent, appendAuditEventInTransaction } from "../../../../lib/audit";
import { errorResponse, requireLocalProfile } from "../../../../lib/auth-server";
import { encryptSensitiveText } from "../../../../lib/encryption";
import { requireVendorOnboardingAccess, requireVendorPermission, type VendorPermission } from "../../../../lib/vendor-access";
import { requireIsoDate } from "../../../../lib/date-controls";
import { validateVendorRegistration, VendorRegistrationValidationError } from "../../../../lib/vendor-registration";
import { IdentityConflictError } from "../../../../lib/identity-conflicts";
import { phoneRequiredForVendors } from "../../../../lib/phone-policy";
import { validateVendorOnboardingDraft, VendorOnboardingDraftError } from "../../../../lib/vendor-onboarding-draft";

const licenceForms = new Set(["20", "21", "20B", "21B", "20F", "21F"]);
const gstPattern = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const ifscPattern = /^[A-Z]{4}0[A-Z0-9]{6}$/;

type SetupVendor = {
  id: number; businessName: string; ownerName: string; phone: string; landline: string; email: string;
  gstNumber: string; licenceNumber: string; address: string; latitude: string; longitude: string;
  homeDelivery: number | boolean; approvalStatus: string; complianceStatus: string; deliveryRadiusKm: number;
  registrationStatus: string; registrationSubmittedAt: string | null; updatedAt: string;
  emailVerified: number | boolean; phoneVerified: number | boolean;
};

type SetupBank = {
  id: number;
  bankName: string;
  accountName: string;
  accountLast4: string;
  ifscCode: string;
  verificationStatus: string;
};

function isPgQueryable(db: D1Database | DbQueryable): db is DbQueryable {
  return Boolean(db && typeof db === "object" && "engine" in db && db.engine === "postgres");
}

function text(value: unknown, maximum: number) {
  return String(value ?? "").trim().slice(0, maximum);
}

function isoDate(value: unknown, label: string, required = true) {
  return requireIsoDate(value, label, !required);
}

async function verifiedVendorDocument(
  conn: D1Database | DbQueryable,
  vendorId: number,
  documentId: unknown,
  purpose: string,
  required = true,
) {
  const id = Number(documentId);
  if (!Number.isInteger(id) || id < 1) {
    if (!required) return null;
    throw new Response(`Upload the ${purpose.replaceAll("_", " ")} document first`, { status: 400 });
  }
  const row = isPgQueryable(conn)
    ? await conn.queryOne<{ id: number }>(
        `
          SELECT id FROM stored_documents
          WHERE id = $1 AND vendor_id = $2 AND purpose = $3 AND status = 'active' AND malware_status = 'content_validated'
          LIMIT 1
        `,
        [id, vendorId, purpose],
      )
    : await (conn as D1Database).prepare(`
        SELECT id FROM stored_documents
        WHERE id = ? AND vendor_id = ? AND purpose = ? AND status = 'active' AND malware_status = 'content_validated'
        LIMIT 1
      `).bind(id, vendorId, purpose).first<{ id: number }>();
  if (!row) throw new Response("The uploaded document could not be verified for this pharmacy", { status: 400 });
  return row.id;
}

/**
 * Bank details can be submitted by the owner while a submitted registration is
 * waiting for review. They are saved as pending like any other bank change.
 * Everyone else needs the usual approved-pharmacy permission.
 */
async function requireBankAccess(request: Request) {
  const { profile } = await requireLocalProfile(request, ["vendor"], { allowIncompleteVendor: true });
  if (profile.vendorAccessStatus !== "review_pending") return requireVendorPermission(request, "accounts.write", { profile });
  const access = await requireVendorOnboardingAccess(request);
  const suspended = await withDomainDb(async (conn) => (isPgQueryable(conn)
    ? conn.queryOne("SELECT 1 AS found FROM vendors WHERE id = $1 AND suspended_at IS NOT NULL", [access.vendorId])
    : (conn as D1Database).prepare("SELECT 1 AS found FROM vendors WHERE id = ? AND suspended_at IS NOT NULL").bind(access.vendorId).first()));
  if (suspended) throw new Response("This pharmacy is suspended. Contact support before changing bank details.", { status: 403 });
  return access;
}

async function loadSetup(conn: D1Database | DbClient, vendorId: number) {
  let vendor: SetupVendor | null;
  let bank: SetupBank | null;
  let licenceRows: Record<string, unknown>[];
  let pharmacistRows: Record<string, unknown>[];

  if (isPgQueryable(conn)) {
    const [v, b, lic, pharm] = await Promise.all([
      conn.queryOne<SetupVendor>(
        `
          SELECT v.id, v.business_name AS "businessName", v.owner_name AS "ownerName", v.phone, v.landline,
            v.email, v.gst_number AS "gstNumber", v.licence_number AS "licenceNumber", v.address, v.latitude, v.longitude,
            v.home_delivery AS "homeDelivery", v.approval_status AS "approvalStatus",
            v.compliance_status AS "complianceStatus", v.delivery_radius_km AS "deliveryRadiusKm",
            v.registration_status AS "registrationStatus", v.registration_submitted_at AS "registrationSubmittedAt",
            v.updated_at AS "updatedAt",
            p.email_verified AS "emailVerified", p.phone_verified AS "phoneVerified"
          FROM vendors v LEFT JOIN account_profiles p ON p.id = v.profile_id
          WHERE v.id = $1 LIMIT 1
        `,
        [vendorId],
      ),
      conn.queryOne<SetupBank>(
        `
          SELECT id, bank_name AS "bankName", account_name AS "accountName", account_last4 AS "accountLast4",
            ifsc_code AS "ifscCode", verification_status AS "verificationStatus"
          FROM vendor_bank_accounts
          WHERE vendor_id = $1 AND active = TRUE
          ORDER BY id DESC LIMIT 1
        `,
        [vendorId],
      ),
      conn.query(
        `
          SELECT l.id, l.licence_number AS "licenceNumber", l.form_type AS "formType",
            l.licence_category AS "licenceCategory", l.issuing_authority AS "issuingAuthority",
            l.issued_on AS "issuedOn", l.valid_from AS "validFrom", l.valid_until AS "validUntil",
            l.document_id AS "documentId", l.verification_status AS "verificationStatus",
            d.original_filename AS "documentName", d.size_bytes AS "documentSizeBytes"
          FROM vendor_licences l LEFT JOIN stored_documents d ON d.id = l.document_id
          WHERE l.vendor_id = $1 ORDER BY l.valid_until DESC, l.id DESC LIMIT 20
        `,
        [vendorId],
      ),
      conn.query(
        `
          SELECT p.id, p.full_name AS "fullName", p.council_name AS "councilName",
            p.registration_number AS "registrationNumber", p.valid_from AS "validFrom",
            p.valid_until AS "validUntil", p.document_id AS "documentId",
            p.verification_status AS "verificationStatus", p.active,
            d.original_filename AS "documentName"
          FROM pharmacists p LEFT JOIN stored_documents d ON d.id = p.document_id
          WHERE p.vendor_id = $1 ORDER BY p.active DESC, p.id DESC LIMIT 20
        `,
        [vendorId],
      ),
    ]);
    vendor = v;
    bank = b;
    licenceRows = lic.rows;
    pharmacistRows = pharm.rows;
  } else {
    const db = conn as D1Database;
    vendor = await db.prepare(`
      SELECT v.id, v.business_name AS businessName, v.owner_name AS ownerName, v.phone, v.landline,
        v.email, v.gst_number AS gstNumber, v.licence_number AS licenceNumber, v.address, v.latitude, v.longitude,
        v.home_delivery AS homeDelivery, v.approval_status AS approvalStatus,
        v.compliance_status AS complianceStatus, v.delivery_radius_km AS deliveryRadiusKm,
        v.registration_status AS registrationStatus, v.registration_submitted_at AS registrationSubmittedAt,
        v.updated_at AS updatedAt,
        p.email_verified AS emailVerified, p.phone_verified AS phoneVerified
      FROM vendors v LEFT JOIN account_profiles p ON p.id = v.profile_id WHERE v.id = ? LIMIT 1
    `).bind(vendorId).first<SetupVendor>();
    bank = await db.prepare(`
      SELECT id, bank_name AS bankName, account_name AS accountName, account_last4 AS accountLast4,
        ifsc_code AS ifscCode, verification_status AS verificationStatus
      FROM vendor_bank_accounts WHERE vendor_id = ? AND active = 1 ORDER BY id DESC LIMIT 1
    `).bind(vendorId).first<SetupBank>();
    const licences = await db.prepare(`
      SELECT l.id, l.licence_number AS licenceNumber, l.form_type AS formType,
        l.licence_category AS licenceCategory, l.issuing_authority AS issuingAuthority,
        l.issued_on AS issuedOn, l.valid_from AS validFrom, l.valid_until AS validUntil,
        l.document_id AS documentId, l.verification_status AS verificationStatus,
        d.original_filename AS documentName, d.size_bytes AS documentSizeBytes
      FROM vendor_licences l LEFT JOIN stored_documents d ON d.id = l.document_id
      WHERE l.vendor_id = ? ORDER BY l.valid_until DESC, l.id DESC LIMIT 20
    `).bind(vendorId).all();
    const pharmacists = await db.prepare(`
      SELECT p.id, p.full_name AS fullName, p.council_name AS councilName,
        p.registration_number AS registrationNumber, p.valid_from AS validFrom,
        p.valid_until AS validUntil, p.document_id AS documentId,
        p.verification_status AS verificationStatus, p.active,
        d.original_filename AS documentName
      FROM pharmacists p LEFT JOIN stored_documents d ON d.id = p.document_id
      WHERE p.vendor_id = ? ORDER BY p.active DESC, p.id DESC LIMIT 20
    `).bind(vendorId).all();
    licenceRows = licences.results;
    pharmacistRows = pharmacists.results;
  }

  return {
    vendor,
    registrationDraft: vendor?.registrationStatus === "draft" ? {
      businessName: vendor.businessName,
      ownerName: vendor.ownerName,
      landline: vendor.landline,
      gstNumber: vendor.gstNumber,
      address: vendor.address,
      latitude: vendor.latitude,
      longitude: vendor.longitude,
      homeDelivery: Boolean(vendor.homeDelivery),
      deliveryRadiusKm: vendor.deliveryRadiusKm,
      licenceNumber: vendor.licenceNumber,
      savedAt: vendor.updatedAt,
    } : null,
    bank,
    bankVerification: bank ? {
      status: String(bank.verificationStatus ?? "pending"),
      message: bank.verificationStatus === "verified"
        ? "Settlement account verified"
        : bank.verificationStatus === "rejected"
          ? "Settlement account needs correction and resubmission"
          : "Settlement account is awaiting administrator verification",
    } : {
      status: "not_submitted",
      message: "Add a settlement account for administrator verification",
    },
    licences: licenceRows,
    pharmacists: pharmacistRows,
  };
}

export async function GET(request: Request) {
  try {
    const { vendorId } = await requireVendorOnboardingAccess(request);
    const payload = await withDomainDb((conn) => loadSetup(conn, vendorId));
    return Response.json(payload, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json() as Record<string, unknown>;
    const action = text(body.action, 40);
    const access = ["registration", "registration_draft", "licence", "pharmacist"].includes(action)
      ? await requireVendorOnboardingAccess(request)
      : action === "bank"
        ? await requireBankAccess(request)
        : await requireVendorPermission(request, action === "profile" ? "profile.manage" : "licence.manage" satisfies VendorPermission);
    const { profile, vendorId } = access;
    const requestId = request.headers.get("cf-ray") ?? "";

    if (action === "registration_draft") {
      let draft: ReturnType<typeof validateVendorOnboardingDraft>;
      try {
        draft = validateVendorOnboardingDraft(body);
      } catch (error) {
        if (error instanceof VendorOnboardingDraftError) return Response.json({ error: error.message }, { status: 400 });
        throw error;
      }
      const setupPayload = await withDomainDb(async (conn) => {
        if (isPgQueryable(conn)) {
          await (conn as DbClient).transaction(async (tx) => {
            const before = await tx.queryOne("SELECT * FROM vendors WHERE id = $1 FOR UPDATE", [vendorId]);
            const result = await tx.execute(
              `UPDATE vendors SET business_name=$1,owner_name=$2,landline=$3,gst_number=$4,licence_number=$5,
                 address=$6,latitude=$7,longitude=$8,home_delivery=$9,delivery_radius_km=$10,updated_at=NOW()
               WHERE id=$11 AND registration_status='draft'`,
              [
                draft.businessName, draft.ownerName, draft.landline, draft.gstNumber, draft.licenceNumber,
                draft.address, draft.latitude, draft.longitude, draft.homeDelivery,
                draft.deliveryRadiusKm, vendorId,
              ],
            );
            if (result.rowCount !== 1) {
              throw new Response("A submitted registration cannot be replaced by a draft", { status: 409 });
            }
            await tx.execute("UPDATE account_profiles SET name=$1,updated_at=NOW() WHERE id=$2", [draft.ownerName, profile.id]);
            await appendAuditEventInTransaction(tx, {
              vendorId, actorProfileId: profile.id, action: "vendor.registration.draft.saved", entityType: "vendor",
              entityId: vendorId, before, after: draft, requestId,
            });
          });
          return loadSetup(conn, vendorId);
        }

        const db = conn as D1Database;
        const before = await db.prepare("SELECT * FROM vendors WHERE id = ? LIMIT 1").bind(vendorId).first();
        const result = await db.prepare(`UPDATE vendors SET business_name=?,owner_name=?,landline=?,gst_number=?,licence_number=?,
          address=?,latitude=?,longitude=?,home_delivery=?,delivery_radius_km=?,updated_at=CURRENT_TIMESTAMP
          WHERE id=? AND registration_status='draft'`).bind(
          draft.businessName, draft.ownerName, draft.landline, draft.gstNumber, draft.licenceNumber,
          draft.address, draft.latitude, draft.longitude, draft.homeDelivery ? 1 : 0,
          draft.deliveryRadiusKm, vendorId,
        ).run();
        if (!Number(result.meta.changes)) return null;
        await db.prepare("UPDATE account_profiles SET name=?,updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(draft.ownerName, profile.id).run();
        await appendAuditEvent({
          vendorId, actorProfileId: profile.id, action: "vendor.registration.draft.saved", entityType: "vendor",
          entityId: vendorId, before, after: draft, requestId,
        }, db);
        return loadSetup(conn, vendorId);
      });
      if (!setupPayload) return Response.json({ error: "A submitted registration cannot be replaced by a draft" }, { status: 409 });
      return Response.json({ saved: true, ...setupPayload });
    }

    if (action === "registration") {
      let registration: ReturnType<typeof validateVendorRegistration>;
      try {
        registration = validateVendorRegistration(body);
      } catch (error) {
        if (error instanceof VendorRegistrationValidationError) return Response.json({ error: error.message }, { status: 400 });
        throw error;
      }
      if (!profile.emailVerified) {
        return Response.json({ error: "Verify the account email before submitting vendor registration" }, { status: 400 });
      }
      if (phoneRequiredForVendors() && (!profile.phoneVerified || profile.phone !== registration.phone)) {
        return Response.json({ error: "Verify this phone number with OTP before submitting vendor registration" }, { status: 400 });
      }

      const setupPayload = await withDomainDb(async (conn) => {
        if (isPgQueryable(conn)) {
          await (conn as DbClient).transaction(async (tx) => {
            const duplicate = await tx.queryOne(
              `
                SELECT id FROM account_profiles WHERE phone = $1 AND id <> $2
                UNION SELECT profile_id AS id FROM vendors WHERE phone = $3 AND id <> $4 LIMIT 1
              `,
              [registration.phone, profile.id, registration.phone, vendorId],
            );
            if (registration.phone && duplicate) throw new IdentityConflictError(["phone"]);
            const documentId = await verifiedVendorDocument(tx, vendorId, registration.documentId, "drug_licence");
            const before = await tx.queryOne("SELECT * FROM vendors WHERE id = $1 FOR UPDATE", [vendorId]);
            await tx.execute(
              `UPDATE vendors SET business_name=$1,owner_name=$2,phone=$3,email=$4,landline=$5,gst_number=$6,licence_number=$7,
                 address=$8,latitude=$9,longitude=$10,home_delivery=$11,delivery_radius_km=$12,
                 registration_status='submitted',registration_submitted_at=COALESCE(registration_submitted_at,NOW()),
                 approval_status=CASE WHEN approval_status='approved' THEN approval_status ELSE 'pending' END,
                 compliance_status='pending',updated_at=NOW() WHERE id=$13`,
              [
                registration.businessName, registration.ownerName, registration.phone, profile.email, registration.landline,
                registration.gstNumber, registration.licenceNumber, registration.address, registration.latitude,
                registration.longitude, registration.homeDelivery, registration.deliveryRadiusKm, vendorId,
              ],
            );
            await tx.execute("UPDATE account_profiles SET name=$1,updated_at=NOW() WHERE id=$2", [registration.ownerName, profile.id]);
            await tx.execute(
              `INSERT INTO vendor_licences (vendor_id,licence_number,form_type,licence_category,issuing_authority,
                 issued_on,valid_from,valid_until,document_id,verification_status)
               VALUES ($1,$2,$3,'retail',$4,$5,$6,$7,$8,'pending')
               ON CONFLICT(vendor_id,licence_number) DO UPDATE SET form_type=EXCLUDED.form_type,
                 issuing_authority=EXCLUDED.issuing_authority,issued_on=EXCLUDED.issued_on,
                 valid_from=EXCLUDED.valid_from,valid_until=EXCLUDED.valid_until,document_id=EXCLUDED.document_id,
                 verification_status='pending',suspended_at=NULL,updated_at=NOW()`,
              [
                vendorId, registration.licenceNumber, registration.formType, registration.issuingAuthority,
                registration.issuedOn, registration.validFrom, registration.validUntil, documentId,
              ],
            );
            await appendAuditEventInTransaction(tx, {
              vendorId, actorProfileId: profile.id, action: "vendor.registration.submitted", entityType: "vendor",
              entityId: vendorId, before, after: { ...registration, documentId }, requestId,
            });
          });
          return loadSetup(conn, vendorId);
        }

        const db = conn as D1Database;
        const duplicate = await db.prepare(`
          SELECT id FROM account_profiles WHERE phone = ? AND id <> ?
          UNION SELECT profile_id AS id FROM vendors WHERE phone = ? AND id <> ? LIMIT 1
        `).bind(registration.phone, profile.id, registration.phone, vendorId).first();
        if (registration.phone && duplicate) throw new IdentityConflictError(["phone"]);
        const documentId = await verifiedVendorDocument(db, vendorId, registration.documentId, "drug_licence");
        const before = await db.prepare("SELECT * FROM vendors WHERE id = ? LIMIT 1").bind(vendorId).first();
        await db.batch([
          db.prepare(`UPDATE vendors SET business_name=?,owner_name=?,phone=?,email=?,landline=?,gst_number=?,licence_number=?,
            address=?,latitude=?,longitude=?,home_delivery=?,delivery_radius_km=?,
            registration_status='submitted',registration_submitted_at=COALESCE(registration_submitted_at,CURRENT_TIMESTAMP),
            approval_status=CASE WHEN approval_status='approved' THEN approval_status ELSE 'pending' END,
            compliance_status='pending',updated_at=CURRENT_TIMESTAMP WHERE id=?`)
            .bind(registration.businessName, registration.ownerName, registration.phone, profile.email, registration.landline,
              registration.gstNumber, registration.licenceNumber, registration.address, registration.latitude,
              registration.longitude, registration.homeDelivery ? 1 : 0, registration.deliveryRadiusKm, vendorId),
          db.prepare("UPDATE account_profiles SET name=?,updated_at=CURRENT_TIMESTAMP WHERE id=?")
            .bind(registration.ownerName, profile.id),
          db.prepare(`INSERT INTO vendor_licences (vendor_id,licence_number,form_type,licence_category,issuing_authority,
            issued_on,valid_from,valid_until,document_id,verification_status)
            VALUES (?,?,?,'retail',?,?,?,?,?,'pending')
            ON CONFLICT(vendor_id,licence_number) DO UPDATE SET form_type=excluded.form_type,
              issuing_authority=excluded.issuing_authority,issued_on=excluded.issued_on,
              valid_from=excluded.valid_from,valid_until=excluded.valid_until,document_id=excluded.document_id,
              verification_status='pending',suspended_at=NULL,updated_at=CURRENT_TIMESTAMP`)
            .bind(vendorId, registration.licenceNumber, registration.formType, registration.issuingAuthority,
              registration.issuedOn, registration.validFrom, registration.validUntil, documentId),
        ]);
        await appendAuditEvent({
          vendorId, actorProfileId: profile.id, action: "vendor.registration.submitted", entityType: "vendor",
          entityId: vendorId, before, after: { ...registration, documentId }, requestId,
        }, db);
        return loadSetup(conn, vendorId);
      });
      return Response.json({ saved: true, ...setupPayload });
    }

    if (action === "profile") {
      const businessName = text(body.businessName, 180);
      const ownerName = text(body.ownerName, 120);
      const phone = text(body.phone, 10).replace(/\D/g, "");
      const landline = text(body.landline, 10).replace(/\D/g, "");
      const gstNumber = text(body.gstNumber, 15).toUpperCase();
      const address = text(body.address, 500);
      const latitude = text(body.latitude, 24);
      const longitude = text(body.longitude, 24);
      const deliveryRadiusKm = Math.max(1, Math.min(Number(body.deliveryRadiusKm) || 5, 50));
      if (!businessName || !ownerName || !address) return Response.json({ error: "Business name, owner name and registered address are required" }, { status: 400 });
      if (phone ? !/^\d{10}$/.test(phone) : phoneRequiredForVendors()) return Response.json({ error: "Phone must contain exactly 10 digits" }, { status: 400 });
      if (landline && !/^\d{10}$/.test(landline)) return Response.json({ error: "Landline must contain exactly 10 digits" }, { status: 400 });
      if (gstNumber && !gstPattern.test(gstNumber)) return Response.json({ error: "GSTIN format is invalid" }, { status: 400 });
      if (phoneRequiredForVendors() && (!profile.phoneVerified || profile.phone !== phone)) return Response.json({ error: "Verify this phone number with OTP before saving the pharmacy profile" }, { status: 400 });
      const lat = Number(latitude); const lon = Number(longitude);
      if (!latitude || !longitude || !Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lon) || lon < -180 || lon > 180) return Response.json({ error: "Valid latitude and longitude are required" }, { status: 400 });

      const setupPayload = await withDomainDb(async (conn) => {
        if (isPgQueryable(conn)) {
          await (conn as DbClient).transaction(async (tx) => {
            const before = await tx.queryOne("SELECT * FROM vendors WHERE id = $1 FOR UPDATE", [vendorId]);
            const duplicate = await tx.queryOne(
              `
                SELECT id FROM account_profiles WHERE phone = $1 AND id <> $2
                UNION SELECT profile_id AS id FROM vendors WHERE phone = $3 AND id <> $4 LIMIT 1
              `,
              [phone, profile.id, phone, vendorId],
            );
            if (phone && duplicate) throw new IdentityConflictError(["phone"]);
            await tx.execute(
              `UPDATE vendors SET business_name = $1, owner_name = $2, phone = $3, landline = $4, gst_number = $5,
                 address = $6, latitude = $7, longitude = $8, home_delivery = $9, delivery_radius_km = $10, updated_at = NOW()
               WHERE id = $11`,
              [businessName, ownerName, phone, landline, gstNumber, address, latitude, longitude, Boolean(body.homeDelivery), deliveryRadiusKm, vendorId],
            );
            await tx.execute("UPDATE account_profiles SET name = $1, updated_at = NOW() WHERE id = $2", [ownerName, profile.id]);
            await appendAuditEventInTransaction(tx, {
              vendorId,
              actorProfileId: profile.id,
              action: "vendor.profile.updated",
              entityType: "vendor",
              entityId: vendorId,
              before,
              after: { businessName, ownerName, phone, landline, gstNumber, address, latitude, longitude, homeDelivery: Boolean(body.homeDelivery), deliveryRadiusKm },
              requestId,
            });
          });
          return loadSetup(conn, vendorId);
        }

        const db = conn as D1Database;
        const before = await db.prepare("SELECT * FROM vendors WHERE id = ? LIMIT 1").bind(vendorId).first();
        const duplicate = await db.prepare(`
          SELECT id FROM account_profiles WHERE phone = ? AND id <> ?
          UNION SELECT profile_id AS id FROM vendors WHERE phone = ? AND id <> ? LIMIT 1
        `).bind(phone, profile.id, phone, vendorId).first();
        if (phone && duplicate) throw new IdentityConflictError(["phone"]);
        await db.batch([
          db.prepare(`UPDATE vendors SET business_name = ?, owner_name = ?, phone = ?, landline = ?, gst_number = ?,
            address = ?, latitude = ?, longitude = ?, home_delivery = ?, delivery_radius_km = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
            .bind(businessName, ownerName, phone, landline, gstNumber, address, latitude, longitude, body.homeDelivery ? 1 : 0, deliveryRadiusKm, vendorId),
          db.prepare("UPDATE account_profiles SET name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").bind(ownerName, profile.id),
        ]);
        await appendAuditEvent({
          vendorId, actorProfileId: profile.id, action: "vendor.profile.updated", entityType: "vendor", entityId: vendorId, before,
          after: { businessName, ownerName, phone, landline, gstNumber, address, latitude, longitude, homeDelivery: Boolean(body.homeDelivery), deliveryRadiusKm },
          requestId,
        }, db);
        return loadSetup(conn, vendorId);
      });
      return Response.json({ saved: true, ...setupPayload });
    }

    if (action === "bank") {
      const bankName = text(body.bankName, 120);
      const accountName = text(body.accountName, 160);
      const accountNumber = text(body.accountNumber, 24).replace(/\s/g, "");
      const ifscCode = text(body.ifscCode, 11).toUpperCase();
      if (!bankName || !accountName || !/^\d{8,18}$/.test(accountNumber) || !ifscPattern.test(ifscCode)) return Response.json({ error: "Enter a valid bank, account name, 8–18 digit account number and IFSC" }, { status: 400 });
      const encrypted = await encryptSensitiveText(accountNumber);

      const setupPayload = await withDomainDb(async (conn) => {
        if (isPgQueryable(conn)) {
          await (conn as DbClient).transaction(async (tx) => {
            const before = await tx.queryOne(
              `SELECT id, bank_name AS "bankName", account_name AS "accountName",
                 account_last4 AS "accountLast4", ifsc_code AS "ifscCode", verification_status AS "verificationStatus"
               FROM vendor_bank_accounts WHERE vendor_id = $1 AND active = TRUE ORDER BY id DESC LIMIT 1 FOR UPDATE`,
              [vendorId],
            );
            await tx.execute(
              "UPDATE vendor_bank_accounts SET active = FALSE, updated_at = NOW() WHERE vendor_id = $1 AND active = TRUE",
              [vendorId],
            );
            const inserted = await tx.queryOne<{ id: number }>(
              `INSERT INTO vendor_bank_accounts (vendor_id, bank_name, account_name, account_number_encrypted,
                 account_last4, ifsc_code, verification_status, active)
               VALUES ($1, $2, $3, $4, $5, $6, 'pending', TRUE)
               RETURNING id`,
              [vendorId, bankName, accountName, encrypted, accountNumber.slice(-4), ifscCode],
            );
            const bankAccountId = Number(inserted?.id ?? 0);
            await appendAuditEventInTransaction(tx, {
              vendorId,
              actorProfileId: profile.id,
              action: "vendor.bank.updated",
              entityType: "vendor_bank_account",
              entityId: bankAccountId,
              before,
              after: { bankName, accountName, accountLast4: accountNumber.slice(-4), ifscCode, verificationStatus: "pending" },
              requestId,
            });
          });
          return loadSetup(conn, vendorId);
        }

        const db = conn as D1Database;
        const before = await db.prepare(`SELECT id, bank_name AS bankName, account_name AS accountName,
          account_last4 AS accountLast4, ifsc_code AS ifscCode, verification_status AS verificationStatus
          FROM vendor_bank_accounts WHERE vendor_id = ? AND active = 1 ORDER BY id DESC LIMIT 1`).bind(vendorId).first();
        const results = await db.batch([
          db.prepare("UPDATE vendor_bank_accounts SET active = 0, updated_at = CURRENT_TIMESTAMP WHERE vendor_id = ? AND active = 1").bind(vendorId),
          db.prepare(`INSERT INTO vendor_bank_accounts (vendor_id, bank_name, account_name, account_number_encrypted,
            account_last4, ifsc_code, verification_status, active) VALUES (?, ?, ?, ?, ?, ?, 'pending', 1)`)
            .bind(vendorId, bankName, accountName, encrypted, accountNumber.slice(-4), ifscCode),
        ]);
        const bankAccountId = Number(results[1].meta.last_row_id);
        await appendAuditEvent({
          vendorId, actorProfileId: profile.id, action: "vendor.bank.updated", entityType: "vendor_bank_account", entityId: bankAccountId,
          before, after: { bankName, accountName, accountLast4: accountNumber.slice(-4), ifscCode, verificationStatus: "pending" }, requestId,
        }, db);
        return loadSetup(conn, vendorId);
      });
      return Response.json({ saved: true, ...setupPayload });
    }

    if (action === "licence") {
      const licenceNumber = text(body.licenceNumber, 80).toUpperCase();
      const formType = text(body.formType, 8).toUpperCase();
      const issuingAuthority = text(body.issuingAuthority, 180);
      const validFrom = isoDate(body.validFrom, "Licence valid-from date")!;
      const validUntil = isoDate(body.validUntil, "Licence valid-until date")!;
      const issuedOn = isoDate(body.issuedOn, "Licence issue date", false);
      if (!licenceNumber || !licenceForms.has(formType) || !issuingAuthority) return Response.json({ error: "Licence number, approved form type and issuing authority are required" }, { status: 400 });
      if (validUntil < validFrom) return Response.json({ error: "Licence expiry must be after the valid-from date" }, { status: 400 });
      if (validUntil < new Date().toISOString().slice(0, 10)) return Response.json({ error: "A replacement licence must not already be expired" }, { status: 400 });

      const setupPayload = await withDomainDb(async (conn) => {
        if (isPgQueryable(conn)) {
          await (conn as DbClient).transaction(async (tx) => {
            const documentId = await verifiedVendorDocument(tx, vendorId, body.documentId, "drug_licence");
            const before = await tx.queryOne<{ id: number }>(
              "SELECT * FROM vendor_licences WHERE vendor_id = $1 AND licence_number = $2 LIMIT 1 FOR UPDATE",
              [vendorId, licenceNumber],
            );
            const savedLicence = await tx.queryOne<{ id: number }>(
              `
                INSERT INTO vendor_licences (vendor_id, licence_number, form_type, licence_category, issuing_authority,
                  issued_on, valid_from, valid_until, document_id, verification_status)
                VALUES ($1, $2, $3, 'retail', $4, $5, $6, $7, $8, 'pending')
                ON CONFLICT(vendor_id, licence_number) DO UPDATE SET form_type = EXCLUDED.form_type,
                  issuing_authority = EXCLUDED.issuing_authority, issued_on = EXCLUDED.issued_on,
                  valid_from = EXCLUDED.valid_from, valid_until = EXCLUDED.valid_until,
                  document_id = EXCLUDED.document_id, verification_status = 'pending', suspended_at = NULL,
                  updated_at = NOW()
                RETURNING id
              `,
              [vendorId, licenceNumber, formType, issuingAuthority, issuedOn, validFrom, validUntil, documentId],
            );
            await tx.execute(
              `UPDATE vendors SET licence_number = $1,
                 compliance_status = CASE WHEN EXISTS(
                   SELECT 1 FROM vendor_licences current_licence
                   WHERE current_licence.vendor_id = vendors.id
                     AND current_licence.verification_status = 'verified'
                     AND current_licence.valid_until >= (NOW() AT TIME ZONE 'UTC')::date
                 ) THEN compliance_status ELSE 'pending' END,
                 updated_at = NOW()
               WHERE id = $2`,
              [licenceNumber, vendorId],
            );
            await appendAuditEventInTransaction(tx, {
              vendorId,
              actorProfileId: profile.id,
              action: before ? "vendor.licence.replacement_submitted" : "vendor.licence.submitted",
              entityType: "vendor_licence",
              entityId: before?.id ?? Number(savedLicence?.id ?? 0),
              before,
              after: { licenceNumber, formType, issuingAuthority, issuedOn, validFrom, validUntil, documentId, verificationStatus: "pending" },
              requestId,
            });
          });
          return loadSetup(conn, vendorId);
        }

        const db = conn as D1Database;
        const documentId = await verifiedVendorDocument(db, vendorId, body.documentId, "drug_licence");
        const before = await db.prepare("SELECT * FROM vendor_licences WHERE vendor_id = ? AND licence_number = ? LIMIT 1")
          .bind(vendorId, licenceNumber).first<{ id: number }>();
        const licenceResult = await db.prepare(`
          INSERT INTO vendor_licences (vendor_id, licence_number, form_type, licence_category, issuing_authority,
            issued_on, valid_from, valid_until, document_id, verification_status)
          VALUES (?, ?, ?, 'retail', ?, ?, ?, ?, ?, 'pending')
          ON CONFLICT(vendor_id, licence_number) DO UPDATE SET form_type = excluded.form_type,
            issuing_authority = excluded.issuing_authority, issued_on = excluded.issued_on,
            valid_from = excluded.valid_from, valid_until = excluded.valid_until,
            document_id = excluded.document_id, verification_status = 'pending', suspended_at = NULL,
            updated_at = CURRENT_TIMESTAMP
        `).bind(vendorId, licenceNumber, formType, issuingAuthority, issuedOn, validFrom, validUntil, documentId).run();
        await db.prepare(`UPDATE vendors SET licence_number = ?,
          compliance_status = CASE WHEN EXISTS(
            SELECT 1 FROM vendor_licences current_licence
            WHERE current_licence.vendor_id = vendors.id
              AND current_licence.verification_status = 'verified'
              AND current_licence.valid_until >= date('now')
          ) THEN compliance_status ELSE 'pending' END,
          updated_at = CURRENT_TIMESTAMP WHERE id = ?`).bind(licenceNumber, vendorId).run();
        await appendAuditEvent({
          vendorId, actorProfileId: profile.id, action: before ? "vendor.licence.replacement_submitted" : "vendor.licence.submitted",
          entityType: "vendor_licence", entityId: before?.id ?? Number(licenceResult.meta.last_row_id), before,
          after: { licenceNumber, formType, issuingAuthority, issuedOn, validFrom, validUntil, documentId, verificationStatus: "pending" },
          requestId,
        }, db);
        return loadSetup(conn, vendorId);
      });
      return Response.json({ saved: true, ...setupPayload });
    }

    if (action === "pharmacist") {
      const fullName = text(body.fullName, 140);
      const councilName = text(body.councilName, 180);
      const registrationNumber = text(body.registrationNumber, 80).toUpperCase();
      const validFrom = isoDate(body.validFrom, "Registration valid-from date", false);
      const validUntil = isoDate(body.validUntil, "Registration valid-until date", false);
      if (!fullName || !councilName || !registrationNumber) return Response.json({ error: "Pharmacist name, State Pharmacy Council and registration number are required" }, { status: 400 });
      if (validFrom && validUntil && validUntil < validFrom) return Response.json({ error: "Registration expiry must be after the valid-from date" }, { status: 400 });

      const setupPayload = await withDomainDb(async (conn) => {
        if (isPgQueryable(conn)) {
          await (conn as DbClient).transaction(async (tx) => {
            const documentId = await verifiedVendorDocument(tx, vendorId, body.documentId, "pharmacist_registration");
            await tx.execute(
              `
                INSERT INTO pharmacists (vendor_id, profile_id, full_name, council_name, registration_number, valid_from,
                  valid_until, document_id, verification_status, active)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'pending', TRUE)
                ON CONFLICT(vendor_id, registration_number) DO UPDATE SET full_name = EXCLUDED.full_name,
                  profile_id = EXCLUDED.profile_id, council_name = EXCLUDED.council_name, valid_from = EXCLUDED.valid_from,
                  valid_until = EXCLUDED.valid_until, document_id = EXCLUDED.document_id,
                  verification_status = 'pending', active = TRUE
              `,
              [vendorId, profile.id, fullName, councilName, registrationNumber, validFrom, validUntil, documentId],
            );
            await tx.execute("UPDATE vendors SET compliance_status = 'pending', updated_at = NOW() WHERE id = $1", [vendorId]);
            await appendAuditEventInTransaction(tx, {
              vendorId, actorProfileId: profile.id, action: "vendor.pharmacist.submitted", entityType: "pharmacist",
              entityId: registrationNumber, after: { fullName, councilName, validFrom, validUntil, documentId }, requestId,
            });
          });
          return loadSetup(conn, vendorId);
        }

        const db = conn as D1Database;
        const documentId = await verifiedVendorDocument(db, vendorId, body.documentId, "pharmacist_registration");
        await db.prepare(`
          INSERT INTO pharmacists (vendor_id, profile_id, full_name, council_name, registration_number, valid_from,
            valid_until, document_id, verification_status, active)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', 1)
          ON CONFLICT(vendor_id, registration_number) DO UPDATE SET full_name = excluded.full_name,
            profile_id = excluded.profile_id, council_name = excluded.council_name, valid_from = excluded.valid_from,
            valid_until = excluded.valid_until, document_id = excluded.document_id,
            verification_status = 'pending', active = 1
        `).bind(vendorId, profile.id, fullName, councilName, registrationNumber, validFrom, validUntil, documentId).run();
        await db.prepare("UPDATE vendors SET compliance_status = 'pending', updated_at = CURRENT_TIMESTAMP WHERE id = ?").bind(vendorId).run();
        await appendAuditEvent({
          vendorId, actorProfileId: profile.id, action: "vendor.pharmacist.submitted", entityType: "pharmacist",
          entityId: registrationNumber, after: { fullName, councilName, validFrom, validUntil, documentId }, requestId,
        }, db);
        return loadSetup(conn, vendorId);
      });
      return Response.json({ saved: true, ...setupPayload });
    }

    return Response.json({ error: "Vendor setup action is invalid" }, { status: 400 });
  } catch (error) {
    return errorResponse(error);
  }
}

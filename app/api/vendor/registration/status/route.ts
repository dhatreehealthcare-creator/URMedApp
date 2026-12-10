import type { DbClient } from "../../../../../db/client";
import { withDomainDb } from "../../../../../db/runtime";
import { errorResponse } from "../../../../../lib/auth-server";
import { requireVendorOnboardingAccess } from "../../../../../lib/vendor-access";
import { reviewRemark, type ReviewEvent } from "../../../../../lib/vendor-compliance-tracker";
import { getVendorRegistrationNextAction } from "../../../../../lib/vendor-registration-status";

type RegistrationSummary = {
  businessName: string;
  ownerName: string;
  email: string;
  phone: string;
  registrationStatus: string;
  registrationSubmittedAt: string | null;
  approvalStatus: string;
  complianceStatus: string;
  reviewNote: string;
  suspendedAt: string | null;
  updatedAt: string;
  currentLicenceCount: number;
  verifiedLicenceCount: number;
  pharmacistCount: number;
  verifiedPharmacistCount: number;
};

type Row = Record<string, unknown>;

function isPgClient(db: D1Database | DbClient): db is DbClient {
  return Boolean(db && typeof db === "object" && "engine" in db && db.engine === "postgres");
}

export async function GET(request: Request) {
  try {
    const { profile, vendorId } = await requireVendorOnboardingAccess(request);
    const data = await withDomainDb(async (conn) => {
      if (isPgClient(conn)) {
        const registration = await conn.queryOne<RegistrationSummary>(
          `
            SELECT v.business_name AS "businessName", v.owner_name AS "ownerName", v.email, v.phone,
              v.registration_status AS "registrationStatus", v.registration_submitted_at AS "registrationSubmittedAt",
              v.approval_status AS "approvalStatus", v.compliance_status AS "complianceStatus",
              v.suspension_reason AS "reviewNote", v.suspended_at AS "suspendedAt", v.updated_at AS "updatedAt",
              (SELECT COUNT(*) FROM vendor_licences l
                WHERE l.vendor_id = v.id AND l.valid_until >= (NOW() AT TIME ZONE 'UTC')::date) AS "currentLicenceCount",
              (SELECT COUNT(*) FROM vendor_licences l
                WHERE l.vendor_id = v.id AND l.verification_status = 'verified'
                  AND l.valid_until >= (NOW() AT TIME ZONE 'UTC')::date) AS "verifiedLicenceCount",
              (SELECT COUNT(*) FROM pharmacists p WHERE p.vendor_id = v.id AND p.active = TRUE) AS "pharmacistCount",
              (SELECT COUNT(*) FROM pharmacists p
                WHERE p.vendor_id = v.id AND p.active = TRUE AND p.verification_status = 'verified'
                  AND (p.valid_until IS NULL OR p.valid_until >= (NOW() AT TIME ZONE 'UTC')::date)) AS "verifiedPharmacistCount"
            FROM vendors v WHERE v.id = $1 LIMIT 1
          `,
          [vendorId],
        );
        if (!registration) return null;

        const [licences, pharmacists, banks, events] = await Promise.all([
          conn.query<Row>(
            `
              SELECT l.id, l.licence_number AS "licenceNumber", l.form_type AS "formType",
                to_char(l.valid_until, 'YYYY-MM-DD') AS "validUntil", l.verification_status AS "verificationStatus",
                l.suspended_at AS "suspendedAt", d.id AS "documentId", d.original_filename AS "documentName",
                d.size_bytes AS "documentSizeBytes", COALESCE(d.uploaded_at, l.created_at) AS "submittedAt"
              FROM vendor_licences l
              LEFT JOIN stored_documents d ON d.id = l.document_id AND d.vendor_id = l.vendor_id AND d.status = 'active'
              WHERE l.vendor_id = $1 ORDER BY l.valid_until DESC, l.id DESC LIMIT 20
            `,
            [vendorId],
          ),
          conn.query<Row>(
            `
              SELECT p.id, p.full_name AS "fullName", p.council_name AS "councilName",
                p.registration_number AS "registrationNumber", to_char(p.valid_until, 'YYYY-MM-DD') AS "validUntil",
                p.verification_status AS "verificationStatus", p.active,
                d.id AS "documentId", d.original_filename AS "documentName",
                d.size_bytes AS "documentSizeBytes", COALESCE(d.uploaded_at, p.created_at) AS "submittedAt"
              FROM pharmacists p
              LEFT JOIN stored_documents d ON d.id = p.document_id AND d.vendor_id = p.vendor_id AND d.status = 'active'
              WHERE p.vendor_id = $1 ORDER BY p.active DESC, p.id DESC LIMIT 20
            `,
            [vendorId],
          ),
          conn.query<Row>(
            `
              SELECT id, bank_name AS "bankName", account_last4 AS "accountLast4", ifsc_code AS "ifscCode",
                verification_status AS "verificationStatus", created_at AS "submittedAt"
              FROM vendor_bank_accounts WHERE vendor_id = $1 AND active = TRUE ORDER BY id DESC LIMIT 1
            `,
            [vendorId],
          ),
          conn.query<ReviewEvent>(
            `
              SELECT entity_type AS "entityType", entity_id AS "entityId", action, reason, after_json AS "afterJson"
              FROM audit_events
              WHERE vendor_id = $1 AND action LIKE 'admin.%'
                AND entity_type IN ('vendor_licence', 'pharmacist', 'vendor_bank_account')
              ORDER BY id DESC LIMIT 200
            `,
            [vendorId],
          ),
        ]);
        return { registration, licences: licences.rows, pharmacists: pharmacists.rows, banks: banks.rows, events: events.rows };
      }

      const db = conn as D1Database;
      const registration = await db.prepare(`
        SELECT v.business_name AS businessName, v.owner_name AS ownerName, v.email, v.phone,
          v.registration_status AS registrationStatus, v.registration_submitted_at AS registrationSubmittedAt,
          v.approval_status AS approvalStatus, v.compliance_status AS complianceStatus,
          v.suspension_reason AS reviewNote, v.suspended_at AS suspendedAt, v.updated_at AS updatedAt,
          (SELECT COUNT(*) FROM vendor_licences l
            WHERE l.vendor_id = v.id AND l.valid_until >= date('now')) AS currentLicenceCount,
          (SELECT COUNT(*) FROM vendor_licences l
            WHERE l.vendor_id = v.id AND l.verification_status = 'verified' AND l.valid_until >= date('now')) AS verifiedLicenceCount,
          (SELECT COUNT(*) FROM pharmacists p WHERE p.vendor_id = v.id AND p.active = 1) AS pharmacistCount,
          (SELECT COUNT(*) FROM pharmacists p
            WHERE p.vendor_id = v.id AND p.active = 1 AND p.verification_status = 'verified'
              AND (p.valid_until IS NULL OR p.valid_until >= date('now'))) AS verifiedPharmacistCount
        FROM vendors v WHERE v.id = ? LIMIT 1
      `).bind(vendorId).first<RegistrationSummary>();
      if (!registration) return null;

      const [licences, pharmacists, banks, events] = await Promise.all([
        db.prepare(`
          SELECT l.id, l.licence_number AS licenceNumber, l.form_type AS formType,
            l.valid_until AS validUntil, l.verification_status AS verificationStatus,
            l.suspended_at AS suspendedAt, d.id AS documentId, d.original_filename AS documentName,
            d.size_bytes AS documentSizeBytes, COALESCE(d.uploaded_at, l.created_at) AS submittedAt
          FROM vendor_licences l
          LEFT JOIN stored_documents d ON d.id = l.document_id AND d.vendor_id = l.vendor_id AND d.status = 'active'
          WHERE l.vendor_id = ? ORDER BY l.valid_until DESC, l.id DESC LIMIT 20
        `).bind(vendorId).all<Row>(),
        db.prepare(`
          SELECT p.id, p.full_name AS fullName, p.council_name AS councilName,
            p.registration_number AS registrationNumber, p.valid_until AS validUntil,
            p.verification_status AS verificationStatus, p.active,
            d.id AS documentId, d.original_filename AS documentName,
            d.size_bytes AS documentSizeBytes, COALESCE(d.uploaded_at, p.created_at) AS submittedAt
          FROM pharmacists p
          LEFT JOIN stored_documents d ON d.id = p.document_id AND d.vendor_id = p.vendor_id AND d.status = 'active'
          WHERE p.vendor_id = ? ORDER BY p.active DESC, p.id DESC LIMIT 20
        `).bind(vendorId).all<Row>(),
        db.prepare(`
          SELECT id, bank_name AS bankName, account_last4 AS accountLast4, ifsc_code AS ifscCode,
            verification_status AS verificationStatus, created_at AS submittedAt
          FROM vendor_bank_accounts WHERE vendor_id = ? AND active = 1 ORDER BY id DESC LIMIT 1
        `).bind(vendorId).all<Row>(),
        db.prepare(`
          SELECT entity_type AS entityType, entity_id AS entityId, action, reason, after_json AS afterJson
          FROM audit_events
          WHERE vendor_id = ? AND action LIKE 'admin.%'
            AND entity_type IN ('vendor_licence', 'pharmacist', 'vendor_bank_account')
          ORDER BY id DESC LIMIT 200
        `).bind(vendorId).all<ReviewEvent>(),
      ]);
      return { registration, licences: licences.results, pharmacists: pharmacists.results, banks: banks.results, events: events.results };
    });

    if (!data) return Response.json({ error: "Vendor registration was not found" }, { status: 404 });
    const { registration, events } = data;
    const emailVerified = Boolean(profile.emailVerified);
    const phoneVerified = Boolean(profile.phoneVerified);
    const counts = {
      currentLicenceCount: Number(registration.currentLicenceCount),
      verifiedLicenceCount: Number(registration.verifiedLicenceCount),
      pharmacistCount: Number(registration.pharmacistCount),
      verifiedPharmacistCount: Number(registration.verifiedPharmacistCount),
    };
    const nextAction = getVendorRegistrationNextAction({
      emailVerified,
      phoneVerified,
      registrationStatus: registration.registrationStatus,
      approvalStatus: registration.approvalStatus,
      complianceStatus: registration.complianceStatus,
      ...counts,
    });
    const number = (value: unknown) => (value === null || value === undefined ? null : Number(value));

    const licences = data.licences.map(({ suspendedAt, ...item }) => ({
      ...item,
      id: Number(item.id),
      documentId: number(item.documentId),
      documentSizeBytes: number(item.documentSizeBytes),
      suspended: Boolean(suspendedAt),
      remarks: reviewRemark(events, "vendor_licence", Number(item.id), String(item.verificationStatus)),
    }));
    // The full council registration number stays on the server.
    const pharmacists = data.pharmacists.map(({ registrationNumber, ...item }) => ({
      ...item,
      id: Number(item.id),
      active: Boolean(item.active),
      documentId: number(item.documentId),
      documentSizeBytes: number(item.documentSizeBytes),
      registrationLast4: String(registrationNumber ?? "").slice(-4),
      remarks: reviewRemark(events, "pharmacist", Number(item.id), String(item.verificationStatus)),
    }));
    const bank = data.banks[0]
      ? { ...data.banks[0], id: Number(data.banks[0].id), remarks: reviewRemark(events, "vendor_bank_account", Number(data.banks[0].id), String(data.banks[0].verificationStatus)) }
      : null;
    const { suspendedAt, ...summary } = registration;

    return Response.json({
      identity: {
        email: profile.email,
        phone: profile.phone,
        emailVerified,
        phoneVerified,
        verificationStatus: profile.identityVerificationStatus,
      },
      registration: { ...summary, ...counts, suspended: Boolean(suspendedAt), nextAction },
      licences,
      pharmacists,
      bank,
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}

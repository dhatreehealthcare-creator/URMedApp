import type { DbClient, DbTransaction } from "../db/client.ts";
import { appendAuditEvent, appendAuditEventInTransaction } from "./audit.ts";
import { testingSwitchOn } from "./testing-switches.ts";

/**
 * TESTING ONLY. Lets an admin approve a pharmacy without a verified licence or pharmacist, so test
 * pharmacies can start selling quickly. Works only on staging with ADMIN_APPROVAL_SHORTCUT_FOR_TESTING=1.
 * The normal route (verify the licence and the pharmacist, then it approves itself) is unchanged.
 * Remove the switch before launch. See docs/PRE-PRODUCTION-TESTING-SWITCHES.md.
 */
export class TestingApprovalError extends Error {
  readonly status: number;
  constructor(message: string, status = 409) {
    super(message);
    this.name = "TestingApprovalError";
    this.status = status;
  }
}

type Database = D1Database | DbClient;
const isPg = (db: Database): db is DbClient => "engine" in db && db.engine === "postgres";

export async function approveVendorForTesting(db: Database, vendorId: number, actorProfileId: number, requestId = "") {
  if (!testingSwitchOn("ADMIN_APPROVAL_SHORTCUT_FOR_TESTING")) throw new TestingApprovalError("The testing approval shortcut is not switched on here", 403);
  if (!Number.isInteger(vendorId) || vendorId < 1) throw new TestingApprovalError("Choose a pharmacy", 400);

  const audit = (before: unknown) => ({
    vendorId, actorProfileId, action: "admin.vendor.approved_for_testing", entityType: "vendor", entityId: vendorId,
    before, after: { registrationStatus: "submitted", approvalStatus: "approved", complianceStatus: "verified", note: "Approved with the testing shortcut. No documents were verified." },
    requestId,
  });

  if (isPg(db)) {
    await db.transaction(async (tx: DbTransaction) => {
      const before = await tx.queryOne<{ registrationStatus: string; approvalStatus: string; complianceStatus: string }>(
        `SELECT registration_status AS "registrationStatus", approval_status AS "approvalStatus", compliance_status AS "complianceStatus" FROM vendors WHERE id = $1 FOR UPDATE`, [vendorId]);
      if (!before) throw new TestingApprovalError("That pharmacy does not exist", 404);
      await tx.execute(
        `UPDATE vendors SET registration_status = 'submitted', registration_submitted_at = COALESCE(registration_submitted_at, NOW()),
           approval_status = 'approved', compliance_status = 'verified', updated_at = NOW() WHERE id = $1`, [vendorId]);
      await appendAuditEventInTransaction(tx, audit(before));
    });
    return;
  }
  const d1 = db as D1Database;
  const before = await d1.prepare("SELECT registration_status AS registrationStatus, approval_status AS approvalStatus, compliance_status AS complianceStatus FROM vendors WHERE id = ?").bind(vendorId).first();
  if (!before) throw new TestingApprovalError("That pharmacy does not exist", 404);
  await d1.prepare(`UPDATE vendors SET registration_status = 'submitted', registration_submitted_at = COALESCE(registration_submitted_at, CURRENT_TIMESTAMP),
    approval_status = 'approved', compliance_status = 'verified', updated_at = CURRENT_TIMESTAMP WHERE id = ?`).bind(vendorId).run();
  await appendAuditEvent(audit(before), d1);
}

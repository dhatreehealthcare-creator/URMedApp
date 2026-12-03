import type { DbClient, DbTransaction } from "../db/client.ts";

/**
 * Canonical customer-facing pharmacy eligibility rule.
 *
 * This deliberately does not replace owner onboarding access. It is for public
 * discovery and customer transactions, where an approval/compliance snapshot
 * is insufficient once a licence or pharmacist registration expires.
 */
export type OperationalVendorPredicateDialect = "sqlite" | "postgres";

export type OperationalVendorPredicateOptions = {
  asOfDate?: string;
  dialect?: OperationalVendorPredicateDialect;
};

function validateAsOfDate(asOfDate: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOfDate)) {
    throw new Error("A safe operational-vendor date is required");
  }
  const parsed = new Date(`${asOfDate}T00:00:00.000Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== asOfDate) {
    throw new Error("A safe operational-vendor date is required");
  }
  return asOfDate;
}

export function currentOperationalVendorPredicate(
  alias: string,
  asOfDateOrOptions?: string | OperationalVendorPredicateOptions,
  extraOptions?: OperationalVendorPredicateOptions,
) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(alias)) {
    throw new Error("A safe SQL vendor alias is required");
  }
  const opts: OperationalVendorPredicateOptions =
    typeof asOfDateOrOptions === "string"
      ? { ...extraOptions, asOfDate: asOfDateOrOptions }
      : (asOfDateOrOptions ?? extraOptions ?? {});
  const dialect: OperationalVendorPredicateDialect = opts.dialect ?? "sqlite";
  const safeAsOfDate = opts.asOfDate !== undefined ? validateAsOfDate(opts.asOfDate) : undefined;

  if (dialect === "postgres") {
    const currentDate = safeAsOfDate === undefined ? "(NOW() AT TIME ZONE 'UTC')::date" : `'${safeAsOfDate}'::date`;
    return `
      ${alias}.registration_status = 'submitted'
      AND ${alias}.approval_status = 'approved'
      AND ${alias}.compliance_status = 'verified'
      AND ${alias}.suspended_at IS NULL
      AND EXISTS (
        SELECT 1 FROM vendor_licences current_licence
        WHERE current_licence.vendor_id = ${alias}.id
          AND current_licence.verification_status = 'verified'
          AND current_licence.suspended_at IS NULL
          AND current_licence.valid_from <= ${currentDate}
          AND current_licence.valid_until >= ${currentDate}
      )
      AND EXISTS (
        SELECT 1 FROM pharmacists current_pharmacist
        WHERE current_pharmacist.vendor_id = ${alias}.id
          AND current_pharmacist.verification_status = 'verified'
          AND current_pharmacist.active = TRUE
          AND (current_pharmacist.valid_from IS NULL OR current_pharmacist.valid_from <= ${currentDate})
          AND (current_pharmacist.valid_until IS NULL OR current_pharmacist.valid_until >= ${currentDate})
      )
    `;
  }

  const currentDate = safeAsOfDate === undefined ? "date('now')" : `date('${safeAsOfDate}')`;
  return `
    ${alias}.registration_status = 'submitted'
    AND ${alias}.approval_status = 'approved'
    AND ${alias}.compliance_status = 'verified'
    AND ${alias}.suspended_at IS NULL
    AND EXISTS (
      SELECT 1 FROM vendor_licences current_licence
      WHERE current_licence.vendor_id = ${alias}.id
        AND current_licence.verification_status = 'verified'
        AND current_licence.suspended_at IS NULL
        AND date(current_licence.valid_from) <= ${currentDate}
        AND date(current_licence.valid_until) >= ${currentDate}
    )
    AND EXISTS (
      SELECT 1 FROM pharmacists current_pharmacist
      WHERE current_pharmacist.vendor_id = ${alias}.id
        AND current_pharmacist.verification_status = 'verified'
        AND current_pharmacist.active = 1
        AND (current_pharmacist.valid_from IS NULL OR date(current_pharmacist.valid_from) <= ${currentDate})
        AND (current_pharmacist.valid_until IS NULL OR date(current_pharmacist.valid_until) >= ${currentDate})
    )
  `;
}

export function currentOperationalVendorExists(
  vendorIdExpression: string,
  alias = "operational_vendor",
  options?: OperationalVendorPredicateOptions,
) {
  if (!/^[A-Za-z_][A-Za-z0-9_.]*$/.test(vendorIdExpression)) {
    throw new Error("A safe SQL vendor identifier is required");
  }
  return `EXISTS (
    SELECT 1 FROM vendors ${alias}
    WHERE ${alias}.id = ${vendorIdExpression}
      AND ${currentOperationalVendorPredicate(alias, options)}
  )`;
}

export function pgOperationalVendorPredicate(alias: string, asOfDate?: string) {
  return currentOperationalVendorPredicate(alias, { asOfDate, dialect: "postgres" });
}

export function pgOperationalVendorExists(
  vendorIdExpression: string,
  alias = "operational_vendor",
  asOfDate?: string,
) {
  return currentOperationalVendorExists(vendorIdExpression, alias, { asOfDate, dialect: "postgres" });
}

export async function isVendorOperational(
  db: D1Database | DbClient | DbTransaction,
  vendorId: number,
  asOfDate?: string,
): Promise<boolean> {
  const safeAsOfDate = asOfDate !== undefined ? validateAsOfDate(asOfDate) : undefined;
  if (db && typeof db === "object" && "engine" in db && db.engine === "postgres") {
    const predicate = pgOperationalVendorPredicate("v", safeAsOfDate);
    const row = await db.queryOne<{ operational: number }>(
      `SELECT 1 AS "operational" FROM vendors v WHERE v.id = $1 AND ${predicate} LIMIT 1`,
      [vendorId],
    );
    return Boolean(row);
  }
  const d1 = db as D1Database;
  const predicate = currentOperationalVendorPredicate("v", safeAsOfDate);
  const row = await d1
    .prepare(`SELECT 1 AS operational FROM vendors v WHERE v.id = ? AND ${predicate} LIMIT 1`)
    .bind(vendorId)
    .first<{ operational: number }>();
  return Boolean(row);
}

import type { DbClient, DbTransaction } from "../../../../db/client";
import { withDomainDb } from "../../../../db/runtime";
import { appendAuditEvent, appendAuditEventInTransaction } from "../../../../lib/audit";
import { errorResponse } from "../../../../lib/auth-server";
import { parseManufacturerProposal } from "../../../../lib/manufacturer-governance";
import { requireVendorPermission } from "../../../../lib/vendor-access";

function isPgClient(value: D1Database | DbClient | DbTransaction): value is DbClient | DbTransaction {
  return Boolean(value && typeof value === "object" && "engine" in value && value.engine === "postgres");
}

function clean(value: unknown, maximum: number) {
  return String(value ?? "").trim().slice(0, maximum);
}

function normalizedName(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

async function loadMasters(database: D1Database | DbClient | DbTransaction, vendorId: number, query = "") {
  const manufacturerQuery = normalizedName(query);
  if (isPgClient(database)) {
    const runRead = async (tx: DbClient | DbTransaction) => {
      const [suppliers, manufacturers] = await Promise.all([
        tx.query(
          `
            SELECT
              id,
              business_name AS "businessName",
              contact_name AS "contactName",
              phone,
              email,
              address,
              gst_number AS "gstNumber",
              drug_licence_number AS "drugLicenceNumber",
              status,
              created_at AS "createdAt",
              updated_at AS "updatedAt"
            FROM suppliers
            WHERE vendor_id = $1
            ORDER BY (status = 'active') DESC, business_name
            LIMIT 200
          `,
          [vendorId],
        ),
        tx.query(
          `
            SELECT m.id, m.name, COUNT(p.id)::int AS "linkedProducts"
            FROM manufacturers m
            JOIN manufacturer_canonical_state state ON state.manufacturer_id = m.id AND state.status = 'active'
            LEFT JOIN products p ON p.manufacturer_id = m.id
            WHERE ($1 = '' OR m.normalized_name LIKE $2 OR EXISTS (
              SELECT 1 FROM manufacturer_aliases alias
              WHERE alias.manufacturer_id = m.id AND alias.normalized_alias LIKE $2
            ))
            GROUP BY m.id, m.name
            ORDER BY "linkedProducts" DESC, m.name
            LIMIT 100
          `,
          [manufacturerQuery, `%${manufacturerQuery}%`],
        ),
      ]);
      return { suppliers: suppliers.rows, manufacturers: manufacturers.rows };
    };
    if ("isTransaction" in database && database.isTransaction === true) {
      return runRead(database);
    }
    return database.transaction(runRead, { isolationLevel: "repeatable_read", readOnly: true });
  }

  const db = database;
  const [suppliers, manufacturers] = await db.batch([
    db.prepare(`
      SELECT id, business_name AS businessName, contact_name AS contactName, phone, email,
        address, gst_number AS gstNumber, drug_licence_number AS drugLicenceNumber,
        status, created_at AS createdAt, updated_at AS updatedAt
      FROM suppliers WHERE vendor_id = ? ORDER BY status = 'active' DESC, business_name LIMIT 200
    `).bind(vendorId),
    db.prepare(`
      SELECT m.id, m.name, COUNT(p.id) AS linkedProducts
      FROM manufacturers m
      JOIN manufacturer_canonical_state state ON state.manufacturer_id = m.id AND state.status = 'active'
      LEFT JOIN products p ON p.manufacturer_id = m.id
      WHERE (? = '' OR m.normalized_name LIKE ? OR EXISTS (
        SELECT 1 FROM manufacturer_aliases alias
        WHERE alias.manufacturer_id = m.id AND alias.normalized_alias LIKE ?
      ))
      GROUP BY m.id, m.name ORDER BY linkedProducts DESC, m.name LIMIT 100
    `).bind(manufacturerQuery, `%${manufacturerQuery}%`, `%${manufacturerQuery}%`),
  ]);
  return { suppliers: suppliers.results, manufacturers: manufacturers.results };
}

export async function GET(request: Request) {
  try {
    const { vendorId } = await requireVendorPermission(request, "purchase.write");
    const query = new URL(request.url).searchParams.get("q") ?? "";
    const masters = await withDomainDb((conn) => loadMasters(conn, vendorId, query));
    return Response.json(masters, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const { profile, vendorId } = await requireVendorPermission(request, "purchase.write");
    const body = await request.json() as Record<string, unknown>;
    const action = clean(body.action, 30);
    const requestId = request.headers.get("cf-ray") ?? "";

    const result = await withDomainDb(async (conn) => {
      if (isPgClient(conn)) {
        return conn.transaction(async (tx) => {
          if (action === "supplier") {
            const id = Number(body.id ?? 0);
            const businessName = clean(body.businessName, 180);
            const contactName = clean(body.contactName, 120);
            const phone = clean(body.phone, 20).replace(/\D/g, "");
            const email = clean(body.email, 180).toLowerCase();
            const address = clean(body.address, 500);
            const gstNumber = clean(body.gstNumber, 15).toUpperCase();
            const drugLicenceNumber = clean(body.drugLicenceNumber, 80).toUpperCase();
            const status = body.status === "inactive" ? "inactive" : "active";
            if (!businessName || !contactName || !/^\d{10}$/.test(phone)) {
              return Response.json({ error: "Business name, contact name and an exact 10-digit phone are required" }, { status: 400 });
            }
            if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
              return Response.json({ error: "Supplier email is invalid" }, { status: 400 });
            }

            const before = id > 0
              ? await tx.queryOne(
                  `SELECT * FROM suppliers WHERE id = $1 AND vendor_id = $2 FOR UPDATE`,
                  [id, vendorId],
                )
              : null;
            if (id > 0 && !before) {
              return Response.json({ error: "Supplier was not found for this pharmacy" }, { status: 404 });
            }

            let savedSupplierId = id;
            if (id > 0) {
              await tx.execute(
                `
                  UPDATE suppliers
                  SET business_name = $1,
                      contact_name = $2,
                      phone = $3,
                      email = $4,
                      address = $5,
                      gst_number = $6,
                      drug_licence_number = $7,
                      status = $8,
                      updated_at = CURRENT_TIMESTAMP
                  WHERE id = $9 AND vendor_id = $10
                `,
                [businessName, contactName, phone, email, address, gstNumber, drugLicenceNumber, status, id, vendorId],
              );
            } else {
              const inserted = await tx.queryOne<{ id: number }>(
                `
                  INSERT INTO suppliers (
                    vendor_id, business_name, contact_name, phone, email, address,
                    gst_number, drug_licence_number, status
                  )
                  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
                  RETURNING id
                `,
                [vendorId, businessName, contactName, phone, email, address, gstNumber, drugLicenceNumber, status],
              );
              savedSupplierId = inserted?.id ?? 0;
            }

            await appendAuditEventInTransaction(tx, {
              vendorId,
              actorProfileId: profile.id,
              action: id > 0 ? "supplier.updated" : "supplier.created",
              entityType: "supplier",
              entityId: savedSupplierId || businessName,
              before,
              after: { businessName, contactName, phone, email, address, gstNumber, drugLicenceNumber, status },
              requestId,
            });
          } else if (action === "manufacturer") {
            const proposal = parseManufacturerProposal({ requestType: "new", proposedName: body.name });
            const inserted = await tx.queryOne<{ id: number }>(
              `
                INSERT INTO manufacturer_change_requests (
                  request_type, submitted_vendor_id, created_by_profile_id, proposed_name, normalized_proposed_name
                )
                SELECT 'new', $1, $2, $3, $4
                WHERE NOT EXISTS (
                  SELECT 1 FROM manufacturers WHERE normalized_name = $4
                )
                AND NOT EXISTS (
                  SELECT 1 FROM manufacturer_aliases WHERE normalized_alias = $4
                )
                RETURNING id
              `,
              [vendorId, profile.id, proposal.proposedName, proposal.normalizedProposedName],
            );
            if (!inserted) {
              return Response.json({ error: "This manufacturer already exists; select the canonical record" }, { status: 409 });
            }
            await appendAuditEventInTransaction(tx, {
              vendorId,
              actorProfileId: profile.id,
              action: "manufacturer.new.proposed",
              entityType: "manufacturer_change_request",
              entityId: inserted.id,
              after: { ...proposal, status: "pending" },
              requestId,
            });
          } else {
            return Response.json({ error: "Master action is invalid" }, { status: 400 });
          }

          return Response.json({ saved: true, ...(await loadMasters(tx, vendorId)) }, { status: 201 });
        });
      }

      const db = conn;
      if (action === "supplier") {
        const id = Number(body.id ?? 0);
        const businessName = clean(body.businessName, 180);
        const contactName = clean(body.contactName, 120);
        const phone = clean(body.phone, 20).replace(/\D/g, "");
        const email = clean(body.email, 180).toLowerCase();
        const address = clean(body.address, 500);
        const gstNumber = clean(body.gstNumber, 15).toUpperCase();
        const drugLicenceNumber = clean(body.drugLicenceNumber, 80).toUpperCase();
        const status = body.status === "inactive" ? "inactive" : "active";
        if (!businessName || !contactName || !/^\d{10}$/.test(phone)) {
          return Response.json({ error: "Business name, contact name and an exact 10-digit phone are required" }, { status: 400 });
        }
        if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return Response.json({ error: "Supplier email is invalid" }, { status: 400 });
        const before = id > 0 ? await db.prepare("SELECT * FROM suppliers WHERE id = ? AND vendor_id = ?").bind(id, vendorId).first() : null;
        if (id > 0 && !before) return Response.json({ error: "Supplier was not found for this pharmacy" }, { status: 404 });
        try {
          if (id > 0) {
            await db.prepare(`UPDATE suppliers SET business_name = ?, contact_name = ?, phone = ?, email = ?, address = ?,
              gst_number = ?, drug_licence_number = ?, status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND vendor_id = ?`)
              .bind(businessName, contactName, phone, email, address, gstNumber, drugLicenceNumber, status, id, vendorId).run();
          } else {
            await db.prepare(`INSERT INTO suppliers (vendor_id, business_name, contact_name, phone, email, address,
              gst_number, drug_licence_number, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
              .bind(vendorId, businessName, contactName, phone, email, address, gstNumber, drugLicenceNumber, status).run();
          }
        } catch (error) {
          if (error instanceof Error && /unique|constraint/i.test(error.message)) return Response.json({ error: "A supplier with this business name already exists" }, { status: 409 });
          throw error;
        }
        await appendAuditEvent({ vendorId, actorProfileId: profile.id, action: id > 0 ? "supplier.updated" : "supplier.created", entityType: "supplier", entityId: id || businessName, before, after: { businessName, contactName, phone, email, address, gstNumber, drugLicenceNumber, status }, requestId });
      } else if (action === "manufacturer") {
        const proposal = parseManufacturerProposal({ requestType: "new", proposedName: body.name });
        const inserted = await db.prepare(`INSERT INTO manufacturer_change_requests (
          request_type, submitted_vendor_id, created_by_profile_id, proposed_name, normalized_proposed_name
        ) SELECT 'new', ?, ?, ?, ? WHERE NOT EXISTS (
          SELECT 1 FROM manufacturers WHERE normalized_name=?
        ) AND NOT EXISTS (SELECT 1 FROM manufacturer_aliases WHERE normalized_alias=?) RETURNING id`)
          .bind(vendorId, profile.id, proposal.proposedName, proposal.normalizedProposedName, proposal.normalizedProposedName, proposal.normalizedProposedName).first<{ id: number }>();
        if (!inserted) return Response.json({ error: "This manufacturer already exists; select the canonical record" }, { status: 409 });
        await appendAuditEvent({ vendorId, actorProfileId: profile.id, action: "manufacturer.new.proposed", entityType: "manufacturer_change_request", entityId: inserted.id, after: { ...proposal, status: "pending" }, requestId });
      } else {
        return Response.json({ error: "Master action is invalid" }, { status: 400 });
      }

      return Response.json({ saved: true, ...(await loadMasters(db, vendorId)) }, { status: 201 });
    });

    return result;
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? String((error as { code?: unknown }).code ?? "") : "";
    if (code === "23505" || (error instanceof Error && /suppliers_vendor_business_uidx|manufacturer_change_requests/i.test(error.message))) {
      return Response.json({ error: "A supplier with this business name already exists" }, { status: 409 });
    }
    return errorResponse(error);
  }
}

import type { DbClient } from "../../../../db/client";
import { withDomainDb } from "../../../../db/runtime";
import { appendAuditEvent } from "../../../../lib/audit";
import { errorResponse } from "../../../../lib/auth-server";
import { normalizePincode } from "../../../../lib/customer-catalog";
import { requireVendorPermission } from "../../../../lib/vendor-access";
import { resolveVendorBranchContext } from "../../../../lib/vendor-branches";

const privateHeaders = { "Cache-Control": "private, no-store" };

function isPgClient(db: D1Database | DbClient): db is DbClient {
  return "engine" in db && db.engine === "postgres";
}

function clean(value: unknown, max: number) {
  return String(value ?? "").trim().slice(0, max);
}

export async function GET(request: Request) {
  try {
    const { profile, vendorId } = await requireVendorPermission(request, "inventory.read");
    const requestedBranchId = new URL(request.url).searchParams.get("branchId");
    const parsedBranchId = requestedBranchId ? Number(requestedBranchId) : null;

    const context = await withDomainDb((conn) =>
      resolveVendorBranchContext(conn, {
        vendorId,
        actorProfileId: profile.id,
        requestedBranchId: parsedBranchId,
      }),
    );

    return Response.json(context, { headers: privateHeaders });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const { profile, vendorId } = await requireVendorPermission(request, "profile.manage");
    const body = (await request.json()) as Record<string, unknown>;
    const action = clean(body.action, 40) || "upsert_branch";
    const requestId = request.headers.get("cf-ray") ?? "";

    const context = await withDomainDb(async (conn) => {
      if (action === "upsert_pincode") {
        const branchId = Number(body.branchId);
        const pincode = normalizePincode(String(body.pincode ?? ""));
        const deliveryEnabled = body.deliveryEnabled !== false;
        const pickupEnabled = body.pickupEnabled !== false;
        const etaMinutes = Math.min(Math.max(Number(body.estimatedEtaMinutes ?? 45) || 45, 10), 1440);
        const active = body.active !== false;

        if (!Number.isInteger(branchId) || branchId < 1 || !pincode) {
          throw new Response("Valid branchId and 6-digit PIN code are required", { status: 400 });
        }

        if (isPgClient(conn)) {
          const branch = await conn.queryOne<{ id: number }>(
            `SELECT id FROM vendor_branches WHERE id = $1 AND vendor_id = $2 LIMIT 1`,
            [branchId, vendorId],
          );
          if (!branch) throw new Response("Branch not found for this pharmacy", { status: 404 });
          await conn.execute(
            `
              INSERT INTO vendor_branch_pincodes (vendor_id, branch_id, pincode, delivery_enabled, pickup_enabled, estimated_eta_minutes, active)
              VALUES ($1, $2, $3, $4, $5, $6, $7)
              ON CONFLICT (branch_id, pincode)
              DO UPDATE SET delivery_enabled = EXCLUDED.delivery_enabled,
                pickup_enabled = EXCLUDED.pickup_enabled,
                estimated_eta_minutes = EXCLUDED.estimated_eta_minutes,
                active = EXCLUDED.active
            `,
            [vendorId, branchId, pincode, deliveryEnabled, pickupEnabled, etaMinutes, active],
          );
        } else {
          const db = conn as D1Database;
          const branch = await db
            .prepare(`SELECT id FROM vendor_branches WHERE id = ? AND vendor_id = ? LIMIT 1`)
            .bind(branchId, vendorId)
            .first<{ id: number }>();
          if (!branch) throw new Response("Branch not found for this pharmacy", { status: 404 });
          await db
            .prepare(
              `
                INSERT INTO vendor_branch_pincodes (vendor_id, branch_id, pincode, delivery_enabled, pickup_enabled, estimated_eta_minutes, active)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT (branch_id, pincode)
                DO UPDATE SET delivery_enabled = excluded.delivery_enabled,
                  pickup_enabled = excluded.pickup_enabled,
                  estimated_eta_minutes = excluded.estimated_eta_minutes,
                  active = excluded.active
              `,
            )
            .bind(vendorId, branchId, pincode, deliveryEnabled ? 1 : 0, pickupEnabled ? 1 : 0, etaMinutes, active ? 1 : 0)
            .run();
        }
        await appendAuditEvent({
          vendorId,
          actorProfileId: profile.id,
          action: "vendor_branch.pincode_updated",
          entityType: "vendor_branch",
          entityId: branchId,
          after: { branchId, pincode, deliveryEnabled, pickupEnabled, etaMinutes, active },
          requestId,
        });
        return resolveVendorBranchContext(conn, { vendorId, actorProfileId: profile.id, requestedBranchId: branchId });
      }

      const branchId = body.branchId ? Number(body.branchId) : 0;
      const branchCode = clean(body.branchCode, 32).toUpperCase().replace(/[^A-Z0-9_-]/g, "") || `BR${Date.now().toString(36).slice(-4).toUpperCase()}`;
      const name = clean(body.name, 120);
      const address = clean(body.address, 300);
      const pincode = clean(body.pincode, 6);
      const phone = clean(body.phone, 20);
      const pickupEnabled = body.pickupEnabled !== false;
      const serviceEnabled = body.serviceEnabled !== false;
      const serviceRadiusKm = Math.min(Math.max(Number(body.serviceRadiusKm ?? 5) || 5, 1), 100);
      const status = body.status === "inactive" ? "inactive" : "active";

      if (!name) throw new Response("Branch name is required", { status: 400 });
      if (pincode && !/^\d{6}$/.test(pincode)) throw new Response("Branch PIN code must be 6 digits", { status: 400 });

      let targetBranchId = branchId;
      if (isPgClient(conn)) {
        if (branchId > 0) {
          const updated = await conn.queryOne<{ id: number }>(
            `
              UPDATE vendor_branches
              SET name = $1, address = $2, pincode = $3, phone = $4,
                  pickup_enabled = $5, service_enabled = $6, service_radius_km = $7,
                  status = $8, updated_at = CURRENT_TIMESTAMP
              WHERE id = $9 AND vendor_id = $10
              RETURNING id
            `,
            [name, address, pincode, phone, pickupEnabled, serviceEnabled, serviceRadiusKm, status, branchId, vendorId],
          );
          if (!updated) throw new Response("Branch not found for this pharmacy", { status: 404 });
          targetBranchId = Number(updated.id);
        } else {
          const created = await conn.queryOne<{ id: number }>(
            `
              INSERT INTO vendor_branches (
                vendor_id, branch_code, name, address, pincode, phone,
                pickup_enabled, service_enabled, service_radius_km, is_default, status
              )
              VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, FALSE, $10)
              RETURNING id
            `,
            [vendorId, branchCode, name, address, pincode, phone, pickupEnabled, serviceEnabled, serviceRadiusKm, status],
          );
          targetBranchId = Number(created!.id);
        }
        if (pincode && status === "active") {
          await conn.execute(
            `
              INSERT INTO vendor_branch_pincodes (vendor_id, branch_id, pincode, delivery_enabled, pickup_enabled, estimated_eta_minutes, active)
              VALUES ($1, $2, $3, $4, $5, 45, TRUE)
              ON CONFLICT (branch_id, pincode) DO NOTHING
            `,
            [vendorId, targetBranchId, pincode, serviceEnabled, pickupEnabled],
          );
        }
      } else {
        const db = conn as D1Database;
        if (branchId > 0) {
          const res = await db
            .prepare(
              `
                UPDATE vendor_branches
                SET name = ?, address = ?, pincode = ?, phone = ?,
                    pickup_enabled = ?, service_enabled = ?, service_radius_km = ?,
                    status = ?, updated_at = CURRENT_TIMESTAMP
                WHERE id = ? AND vendor_id = ?
              `,
            )
            .bind(name, address, pincode, phone, pickupEnabled ? 1 : 0, serviceEnabled ? 1 : 0, serviceRadiusKm, status, branchId, vendorId)
            .run();
          if (!res.meta.changes) throw new Response("Branch not found for this pharmacy", { status: 404 });
        } else {
          const res = await db
            .prepare(
              `
                INSERT INTO vendor_branches (
                  vendor_id, branch_code, name, address, pincode, phone,
                  pickup_enabled, service_enabled, service_radius_km, is_default, status
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
              `,
            )
            .bind(vendorId, branchCode, name, address, pincode, phone, pickupEnabled ? 1 : 0, serviceEnabled ? 1 : 0, serviceRadiusKm, status)
            .run();
          targetBranchId = Number(res.meta.last_row_id);
        }
        if (pincode && status === "active") {
          await db
            .prepare(
              `
                INSERT OR IGNORE INTO vendor_branch_pincodes (vendor_id, branch_id, pincode, delivery_enabled, pickup_enabled, estimated_eta_minutes, active)
                VALUES (?, ?, ?, ?, ?, 45, 1)
              `,
            )
            .bind(vendorId, targetBranchId, pincode, serviceEnabled ? 1 : 0, pickupEnabled ? 1 : 0)
            .run();
        }
      }

      await appendAuditEvent({
        vendorId,
        actorProfileId: profile.id,
        action: branchId > 0 ? "vendor_branch.updated" : "vendor_branch.created",
        entityType: "vendor_branch",
        entityId: targetBranchId,
        after: { branchCode, name, pincode, status },
        requestId,
      });

      return resolveVendorBranchContext(conn, {
        vendorId,
        actorProfileId: profile.id,
        requestedBranchId: status === "active" ? targetBranchId : null,
      });
    });

    return Response.json(context, { status: 201, headers: privateHeaders });
  } catch (error) {
    return errorResponse(error);
  }
}

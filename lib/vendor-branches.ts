import type { DbClient, DbTransaction } from "../db/client.ts";

export type BranchDb = D1Database | DbClient | DbTransaction;

export type VendorBranchDto = {
  id: number;
  vendorId: number;
  branchCode: string;
  name: string;
  address: string;
  pincode: string;
  latitude: string;
  longitude: string;
  phone: string;
  pickupEnabled: boolean;
  serviceEnabled: boolean;
  serviceRadiusKm: number;
  isDefault: boolean;
  status: "active" | "inactive";
  pincodes: Array<{
    id: number;
    pincode: string;
    deliveryEnabled: boolean;
    pickupEnabled: boolean;
    estimatedEtaMinutes: number;
  }>;
};

export type VendorBranchContext = {
  activeBranchId: number;
  staffBranchId: number | null;
  branch: VendorBranchDto;
  branches: VendorBranchDto[];
};

function isPgQueryable(db: BranchDb): db is DbClient | DbTransaction {
  return Boolean(db && typeof db === "object" && "engine" in db && db.engine === "postgres");
}

function mapBranchRow(raw: Record<string, unknown>, pincodes: VendorBranchDto["pincodes"]): VendorBranchDto {
  return {
    id: Number(raw.id),
    vendorId: Number(raw.vendorId),
    branchCode: String(raw.branchCode ?? "MAIN"),
    name: String(raw.name ?? "Main Branch"),
    address: String(raw.address ?? ""),
    pincode: String(raw.pincode ?? ""),
    latitude: String(raw.latitude ?? ""),
    longitude: String(raw.longitude ?? ""),
    phone: String(raw.phone ?? ""),
    pickupEnabled: Boolean(raw.pickupEnabled),
    serviceEnabled: Boolean(raw.serviceEnabled),
    serviceRadiusKm: Number(raw.serviceRadiusKm ?? 5),
    isDefault: Boolean(raw.isDefault),
    status: String(raw.status ?? "active") === "inactive" ? "inactive" : "active",
    pincodes,
  };
}

export async function ensureVendorDefaultBranch(
  conn: BranchDb,
  vendorId: number,
): Promise<number> {
  if (isPgQueryable(conn)) {
    const existing = await conn.queryOne<{ id: number }>(
      `SELECT id FROM vendor_branches WHERE vendor_id = $1 AND status = 'active' ORDER BY is_default DESC, id ASC LIMIT 1`,
      [vendorId],
    );
    if (existing) return Number(existing.id);

    const inserted = await conn.queryOne<{ id: number }>(
      `
        INSERT INTO vendor_branches (vendor_id, branch_code, name, address, is_default, status)
        SELECT v.id, 'MAIN', COALESCE(NULLIF(btrim(v.business_name), ''), 'Main Branch'), v.address, TRUE, 'active'
        FROM vendors v WHERE v.id = $1
        ON CONFLICT (vendor_id, branch_code) DO UPDATE SET status = 'active', is_default = TRUE
        RETURNING id
      `,
      [vendorId],
    );
    if (!inserted) throw new Response("Vendor not found", { status: 404 });
    return Number(inserted.id);
  }

  const db = conn as D1Database;
  const existing = await db
    .prepare(`SELECT id FROM vendor_branches WHERE vendor_id = ? AND status = 'active' ORDER BY is_default DESC, id ASC LIMIT 1`)
    .bind(vendorId)
    .first<{ id: number }>();
  if (existing) return Number(existing.id);

  await db
    .prepare(
      `
        INSERT OR IGNORE INTO vendor_branches (vendor_id, branch_code, name, address, is_default, status)
        SELECT v.id, 'MAIN', COALESCE(NULLIF(trim(v.business_name), ''), 'Main Branch'), v.address, 1, 'active'
        FROM vendors v WHERE v.id = ?
      `,
    )
    .bind(vendorId)
    .run();
  const created = await db
    .prepare(`SELECT id FROM vendor_branches WHERE vendor_id = ? ORDER BY is_default DESC, id ASC LIMIT 1`)
    .bind(vendorId)
    .first<{ id: number }>();
  if (!created) throw new Response("Vendor not found", { status: 404 });
  return Number(created.id);
}

export async function listVendorBranches(
  conn: BranchDb,
  vendorId: number,
): Promise<VendorBranchDto[]> {
  await ensureVendorDefaultBranch(conn, vendorId);

  if (isPgQueryable(conn)) {
    const [branchRes, pinRes] = await Promise.all([
      conn.query<Record<string, unknown>>(
        `
          SELECT id, vendor_id AS "vendorId", branch_code AS "branchCode", name, address, pincode,
            latitude, longitude, phone, pickup_enabled AS "pickupEnabled", service_enabled AS "serviceEnabled",
            service_radius_km AS "serviceRadiusKm", is_default AS "isDefault", status
          FROM vendor_branches
          WHERE vendor_id = $1
          ORDER BY is_default DESC, id ASC
        `,
        [vendorId],
      ),
      conn.query<Record<string, unknown>>(
        `
          SELECT id, branch_id AS "branchId", pincode, delivery_enabled AS "deliveryEnabled",
            pickup_enabled AS "pickupEnabled", estimated_eta_minutes AS "estimatedEtaMinutes"
          FROM vendor_branch_pincodes
          WHERE vendor_id = $1 AND active = TRUE
          ORDER BY pincode ASC
        `,
        [vendorId],
      ),
    ]);
    const pinMap = new Map<number, VendorBranchDto["pincodes"]>();
    for (const p of pinRes.rows) {
      const bid = Number(p.branchId);
      const list = pinMap.get(bid) ?? [];
      list.push({
        id: Number(p.id),
        pincode: String(p.pincode),
        deliveryEnabled: Boolean(p.deliveryEnabled),
        pickupEnabled: Boolean(p.pickupEnabled),
        estimatedEtaMinutes: Number(p.estimatedEtaMinutes ?? 45),
      });
      pinMap.set(bid, list);
    }
    return branchRes.rows.map((row) => mapBranchRow(row, pinMap.get(Number(row.id)) ?? []));
  }

  const db = conn as D1Database;
  const [branchRes, pinRes] = await Promise.all([
    db
      .prepare(
        `
          SELECT id, vendor_id AS vendorId, branch_code AS branchCode, name, address, pincode,
            latitude, longitude, phone, pickup_enabled AS pickupEnabled, service_enabled AS serviceEnabled,
            service_radius_km AS serviceRadiusKm, is_default AS isDefault, status
          FROM vendor_branches
          WHERE vendor_id = ?
          ORDER BY is_default DESC, id ASC
        `,
      )
      .bind(vendorId)
      .all<Record<string, unknown>>(),
    db
      .prepare(
        `
          SELECT id, branch_id AS branchId, pincode, delivery_enabled AS deliveryEnabled,
            pickup_enabled AS pickupEnabled, estimated_eta_minutes AS estimatedEtaMinutes
          FROM vendor_branch_pincodes
          WHERE vendor_id = ? AND active = 1
          ORDER BY pincode ASC
        `,
      )
      .bind(vendorId)
      .all<Record<string, unknown>>(),
  ]);

  const pinMap = new Map<number, VendorBranchDto["pincodes"]>();
  for (const p of pinRes.results) {
    const bid = Number(p.branchId);
    const list = pinMap.get(bid) ?? [];
    list.push({
      id: Number(p.id),
      pincode: String(p.pincode),
      deliveryEnabled: Boolean(p.deliveryEnabled),
      pickupEnabled: Boolean(p.pickupEnabled),
      estimatedEtaMinutes: Number(p.estimatedEtaMinutes ?? 45),
    });
    pinMap.set(bid, list);
  }
  return branchRes.results.map((row) => mapBranchRow(row, pinMap.get(Number(row.id)) ?? []));
}

export async function queryStaffAssignedBranchId(
  conn: BranchDb,
  vendorId: number,
  profileId: number,
): Promise<number | null> {
  if (isPgQueryable(conn)) {
    const owner = await conn.queryOne<{ profileId: number }>(
      `SELECT profile_id AS "profileId" FROM vendors WHERE id = $1 LIMIT 1`,
      [vendorId],
    );
    if (owner && Number(owner.profileId) === profileId) return null;
    const staff = await conn.queryOne<{ branchId: number | null }>(
      `SELECT branch_id AS "branchId" FROM vendor_staff WHERE vendor_id = $1 AND profile_id = $2 AND status = 'active' LIMIT 1`,
      [vendorId, profileId],
    );
    return staff?.branchId ? Number(staff.branchId) : null;
  }

  const db = conn as D1Database;
  const owner = await db
    .prepare(`SELECT profile_id AS profileId FROM vendors WHERE id = ? LIMIT 1`)
    .bind(vendorId)
    .first<{ profileId: number }>();
  if (owner && Number(owner.profileId) === profileId) return null;
  const staff = await db
    .prepare(`SELECT branch_id AS branchId FROM vendor_staff WHERE vendor_id = ? AND profile_id = ? AND status = 'active' LIMIT 1`)
    .bind(vendorId, profileId)
    .first<{ branchId: number | null }>();
  return staff?.branchId ? Number(staff.branchId) : null;
}

export async function resolveVendorBranchContext(
  conn: BranchDb,
  input: {
    vendorId: number;
    actorProfileId: number;
    requestedBranchId?: number | null;
  },
): Promise<VendorBranchContext> {
  const [branches, staffBranchId] = await Promise.all([
    listVendorBranches(conn, input.vendorId),
    queryStaffAssignedBranchId(conn, input.vendorId, input.actorProfileId),
  ]);
  const activeBranches = branches.filter((branch) => branch.status === "active");
  if (!activeBranches.length) {
    throw new Response("No active branch is configured for this pharmacy", { status: 409 });
  }

  const requested = input.requestedBranchId ?? null;
  if (requested !== null) {
    if (!Number.isInteger(requested) || requested < 1) {
      throw new Response("Selected branchId is invalid", { status: 400 });
    }
    if (staffBranchId !== null && requested !== staffBranchId) {
      throw new Response("Your staff account is restricted to an assigned pharmacy branch", { status: 403 });
    }
    const matched = activeBranches.find((branch) => branch.id === requested);
    if (!matched) {
      throw new Response("The selected pharmacy branch was not found or is inactive", { status: 404 });
    }
    return {
      activeBranchId: matched.id,
      staffBranchId,
      branch: matched,
      branches: staffBranchId !== null ? activeBranches.filter((b) => b.id === staffBranchId) : activeBranches,
    };
  }

  const fallbackBranch =
    (staffBranchId !== null ? activeBranches.find((b) => b.id === staffBranchId) : undefined) ??
    activeBranches.find((b) => b.isDefault) ??
    activeBranches[0];

  if (!fallbackBranch) {
    throw new Response("Your assigned pharmacy branch is inactive", { status: 403 });
  }

  return {
    activeBranchId: fallbackBranch.id,
    staffBranchId,
    branch: fallbackBranch,
    branches: staffBranchId !== null ? activeBranches.filter((b) => b.id === staffBranchId) : activeBranches,
  };
}

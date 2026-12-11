import type { DbClient, DbTransaction } from "../db/client.ts";
import { VEHICLE_TYPES, type Rider } from "./rider-types.ts";
import { appendAuditEvent, appendAuditEventInTransaction } from "./audit.ts";
import { normalizeIndianMobile, normalizeProviderEmail, providerVerificationState, type ProviderIdentityClaims } from "./identity-verification.ts";

/**
 * Riders are added by an administrator, who never sets a password. The profile is
 * held under a placeholder sign-in id until someone signs in with a *verified*
 * email that matches, and is then linked to that sign-in.
 */
const INVITE_PREFIX = "rider-invite:";
export class RiderError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "RiderError";
    this.status = status;
  }
}

type Database = D1Database | DbClient | DbTransaction;
const isPg = (db: Database): db is DbClient => "engine" in db && db.engine === "postgres";
const clean = (value: unknown, maximum: number) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, maximum);

export function parseRiderInput(body: Record<string, unknown>) {
  const name = clean(body.name, 120);
  const email = normalizeProviderEmail(body.email);
  const phone = normalizeIndianMobile(body.phone);
  const vehicleType = clean(body.vehicleType, 20) || "bike";
  if (name.length < 2) throw new RiderError("Enter the rider's name");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new RiderError("Enter a valid email address");
  if (!phone) throw new RiderError("Enter a 10-digit mobile number");
  if (!(VEHICLE_TYPES as readonly string[]).includes(vehicleType)) throw new RiderError("Choose a vehicle type");
  return { name, email, phone, vehicleType, vehicleNumber: clean(body.vehicleNumber, 20).toUpperCase(), licenceNumber: clean(body.licenceNumber, 40).toUpperCase() };
}

const LIST = `SELECT agent.id AS "agentId", p.name, p.email, p.phone, agent.vehicle_type AS "vehicleType",
    agent.vehicle_number AS "vehicleNumber", p.status, p.auth_user_id AS "authUserId",
    agent.availability_status AS "availabilityStatus",
    (SELECT COUNT(*) FROM delivery_assignments a WHERE a.agent_id = agent.id AND a.status NOT IN ('delivered', 'cancelled')) AS "openDeliveries"
  FROM delivery_agents agent JOIN account_profiles p ON p.id = agent.profile_id
  WHERE p.role = 'delivery'
  ORDER BY CASE p.status WHEN 'active' THEN 0 ELSE 1 END, p.name, agent.id`;

type Row = Omit<Rider, "active" | "signedIn" | "openDeliveries"> & { status: string; authUserId: string; openDeliveries: number | string };

export async function listRiders(db: Database): Promise<Rider[]> {
  const rows = isPg(db) ? (await db.query<Row>(LIST)).rows : (await (db as D1Database).prepare(LIST).all<Row>()).results;
  return rows.map(({ status, authUserId, openDeliveries, agentId, ...rider }) => ({
    ...rider, agentId: Number(agentId), openDeliveries: Number(openDeliveries),
    active: status === "active", signedIn: !authUserId.startsWith(INVITE_PREFIX),
  }));
}

const TAKEN = "That email or mobile number already has a Medby account. Use different details for the rider.";
const isDuplicate = (error: unknown) => /unique|duplicate/i.test(`${(error as Error)?.message} ${(error as { cause?: Error })?.cause?.message ?? ""}`);

export async function createRider(db: D1Database | DbClient, body: Record<string, unknown>, adminProfileId: number, requestId = "") {
  const rider = parseRiderInput(body);
  const placeholder = `${INVITE_PREFIX}${crypto.randomUUID()}`;
  const audit = { actorProfileId: adminProfileId, action: "delivery.rider_added", entityType: "delivery_agent", after: { vehicleType: rider.vehicleType }, requestId };
  try {
    if (isPg(db)) {
      return await db.transaction(async (tx) => {
        const profile = await tx.queryOne<{ id: number }>(
          `INSERT INTO account_profiles (auth_user_id, role, name, email, phone, email_verified, phone_verified, status)
           VALUES ($1, 'delivery', $2, $3, $4, FALSE, FALSE, 'active') RETURNING id`,
          [placeholder, rider.name, rider.email, rider.phone],
        );
        const agent = await tx.queryOne<{ id: number }>(
          "INSERT INTO delivery_agents (profile_id, vehicle_type, vehicle_number, licence_number) VALUES ($1, $2, $3, $4) RETURNING id",
          [profile!.id, rider.vehicleType, rider.vehicleNumber, rider.licenceNumber],
        );
        await appendAuditEventInTransaction(tx, { ...audit, entityId: Number(agent!.id) });
        return { agentId: Number(agent!.id) };
      });
    }
    await db.batch([
      db.prepare(`INSERT INTO account_profiles (auth_user_id, role, name, email, phone, email_verified, phone_verified, status)
        VALUES (?, 'delivery', ?, ?, ?, 0, 0, 'active')`).bind(placeholder, rider.name, rider.email, rider.phone),
      db.prepare(`INSERT INTO delivery_agents (profile_id, vehicle_type, vehicle_number, licence_number)
        SELECT id, ?, ?, ? FROM account_profiles WHERE auth_user_id = ?`).bind(rider.vehicleType, rider.vehicleNumber, rider.licenceNumber, placeholder),
    ]);
    const agent = await db.prepare("SELECT agent.id FROM delivery_agents agent JOIN account_profiles p ON p.id = agent.profile_id WHERE p.auth_user_id = ?")
      .bind(placeholder).first<{ id: number }>();
    await appendAuditEvent({ ...audit, entityId: Number(agent!.id) }, db);
    return { agentId: Number(agent!.id) };
  } catch (error) {
    if (isDuplicate(error)) throw new RiderError(TAKEN, 409);
    throw error;
  }
}

/** A paused rider cannot sign in or be given deliveries. Their history is kept. */
export async function setRiderActive(db: D1Database | DbClient, agentId: number, active: boolean, adminProfileId: number, requestId = "") {
  const rider = (await listRiders(db)).find((item) => item.agentId === agentId);
  if (!rider) throw new RiderError("Rider not found", 404);
  if (!active && rider.openDeliveries > 0) throw new RiderError("This rider still has a delivery in progress. Finish or cancel it first.", 409);
  const status = active ? "active" : "suspended";
  const profile = "UPDATE account_profiles SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE role = 'delivery' AND id = (SELECT profile_id FROM delivery_agents WHERE id = ?)";
  const offline = "UPDATE delivery_agents SET availability_status = 'offline', updated_at = CURRENT_TIMESTAMP WHERE id = ?";
  const audit = { actorProfileId: adminProfileId, action: active ? "delivery.rider_reactivated" : "delivery.rider_paused", entityType: "delivery_agent", entityId: agentId, requestId };
  if (isPg(db)) {
    await db.transaction(async (tx) => {
      await tx.execute(profile.replace("?", "$1").replace("?", "$2"), [status, agentId]);
      await tx.execute(offline.replace("?", "$1"), [agentId]);
      await appendAuditEventInTransaction(tx, audit);
    });
    return;
  }
  await db.batch([db.prepare(profile).bind(status, agentId), db.prepare(offline).bind(agentId)]);
  await appendAuditEvent(audit, db);
}

/** Links a rider added by an administrator to the sign-in that proves it owns their email. */
export async function claimRiderInvite(db: Database, user: ProviderIdentityClaims & { id: string }): Promise<boolean> {
  const { email, emailVerified } = providerVerificationState(user);
  if (!email || !emailVerified || user.id.startsWith(INVITE_PREFIX)) return false;
  const sql = (a: string, b: string) => `UPDATE account_profiles SET auth_user_id = ${a}, updated_at = CURRENT_TIMESTAMP
    WHERE role = 'delivery' AND status = 'active' AND auth_user_id LIKE '${INVITE_PREFIX}%' AND lower(trim(email)) = ${b} RETURNING id`;
  const row = isPg(db)
    ? await db.queryOne(sql("$1", "$2"), [user.id, email])
    : await (db as D1Database).prepare(sql("?", "?")).bind(user.id, email).first();
  return Boolean(row);
}

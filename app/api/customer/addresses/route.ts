import type { DbClient, DbQueryable } from "../../../../db/client";
import { withDomainDb } from "../../../../db/runtime";
import { appendAuditEvent, appendAuditEventInTransaction } from "../../../../lib/audit";
import { errorResponse, requireLocalProfile, type LocalProfile } from "../../../../lib/auth-server";
import { CustomerAddressValidationError, validateCustomerAddress } from "../../../../lib/customer-address";

const CUSTOMER_ADDRESS_LOCK_NAMESPACE = 1128351300; // 'CADD'

type CustomerAddressRow = {
  id: number;
  label: string;
  address: string;
  latitude: string;
  longitude: string;
  isDefault: number | boolean;
  createdAt: string;
};

function isPgQueryable(db: D1Database | DbQueryable): db is DbQueryable {
  return Boolean(db && typeof db === "object" && "engine" in db && db.engine === "postgres");
}

async function addressResponseWithConn(conn: D1Database | DbQueryable, profile: LocalProfile) {
  const rows = isPgQueryable(conn)
    ? (
        await conn.query<CustomerAddressRow>(
          `
            SELECT id, label, address, latitude, longitude,
              is_default AS "isDefault", created_at AS "createdAt"
            FROM customer_addresses
            WHERE profile_id = $1
            ORDER BY is_default DESC, id DESC
          `,
          [profile.id],
        )
      ).rows
    : (
        await (conn as D1Database).prepare(`SELECT id,label,address,latitude,longitude,
          is_default AS isDefault,created_at AS createdAt FROM customer_addresses
          WHERE profile_id=? ORDER BY is_default DESC,id DESC`).bind(profile.id).all<CustomerAddressRow>()
      ).results;

  return {
    identity: { name: profile.name, email: profile.email, phone: profile.phone },
    addresses: rows.map((address) => ({ ...address, isDefault: Boolean(address.isDefault) })),
  };
}

export async function GET(request: Request) {
  try {
    const { profile } = await requireLocalProfile(request, ["customer"]);
    const data = await withDomainDb((conn) => addressResponseWithConn(conn, profile));
    return Response.json(data, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const { profile } = await requireLocalProfile(request, ["customer"]);
    const body = await request.json() as Record<string, unknown>;
    const action = String(body.action ?? "save");
    const requestId = request.headers.get("cf-ray") ?? "";

    if (action === "set_default") {
      const id = Number(body.id);
      if (!Number.isInteger(id) || id < 1) {
        return Response.json({ error: "Choose a valid saved address" }, { status: 400 });
      }
      const outcome = await withDomainDb(async (conn) => {
        if (isPgQueryable(conn)) {
          return (conn as DbClient).transaction(async (tx) => {
            await tx.execute(
              "SELECT pg_advisory_xact_lock($1, hashtext($2::text))",
              [CUSTOMER_ADDRESS_LOCK_NAMESPACE, String(profile.id)],
            );
            const owned = await tx.queryOne<{ id: number }>(
              "SELECT id FROM customer_addresses WHERE id = $1 AND profile_id = $2 LIMIT 1",
              [id, profile.id],
            );
            if (!owned) {
              return { notFound: true as const };
            }
            await tx.execute(
              "UPDATE customer_addresses SET is_default = FALSE WHERE profile_id = $1",
              [profile.id],
            );
            await tx.execute(
              "UPDATE customer_addresses SET is_default = TRUE WHERE id = $1 AND profile_id = $2",
              [id, profile.id],
            );
            await appendAuditEventInTransaction(tx, {
              actorProfileId: profile.id,
              action: "customer.address.default_changed",
              entityType: "customer_address",
              entityId: id,
              after: { isDefault: true },
              requestId,
            });
            return {
              notFound: false as const,
              data: await addressResponseWithConn(tx, profile),
            };
          });
        }

        const db = conn as D1Database;
        const owned = await db.prepare("SELECT id FROM customer_addresses WHERE id=? AND profile_id=? LIMIT 1")
          .bind(id, profile.id).first<{ id: number }>();
        if (!owned) {
          return { notFound: true as const };
        }
        await db.batch([
          db.prepare("UPDATE customer_addresses SET is_default=0 WHERE profile_id=?").bind(profile.id),
          db.prepare("UPDATE customer_addresses SET is_default=1 WHERE id=? AND profile_id=?").bind(id, profile.id),
        ]);
        await appendAuditEvent({
          actorProfileId: profile.id,
          action: "customer.address.default_changed",
          entityType: "customer_address",
          entityId: id,
          after: { isDefault: true },
          requestId,
        }, db);
        return {
          notFound: false as const,
          data: await addressResponseWithConn(db, profile),
        };
      });

      if (outcome.notFound) {
        return Response.json({ error: "Saved address not found" }, { status: 404 });
      }
      return Response.json({ updated: true, selectedAddressId: id, ...outcome.data });
    }

    if (action !== "save") {
      return Response.json({ error: "Address action is invalid" }, { status: 400 });
    }

    let address: ReturnType<typeof validateCustomerAddress>;
    try {
      address = validateCustomerAddress(body);
    } catch (error) {
      if (error instanceof CustomerAddressValidationError) {
        return Response.json({ error: error.message }, { status: 400 });
      }
      throw error;
    }
    const requestedId = body.id === undefined || body.id === null || body.id === "" ? null : Number(body.id);
    if (requestedId !== null && (!Number.isInteger(requestedId) || requestedId < 1)) {
      return Response.json({ error: "Saved address is invalid" }, { status: 400 });
    }

    const outcome = await withDomainDb(async (conn) => {
      if (isPgQueryable(conn)) {
        return (conn as DbClient).transaction(async (tx) => {
          await tx.execute(
            "SELECT pg_advisory_xact_lock($1, hashtext($2::text))",
            [CUSTOMER_ADDRESS_LOCK_NAMESPACE, String(profile.id)],
          );
          const existing = requestedId === null ? null : await tx.queryOne<CustomerAddressRow>(
            `
              SELECT id, label, address, latitude, longitude,
                is_default AS "isDefault", created_at AS "createdAt"
              FROM customer_addresses
              WHERE id = $1 AND profile_id = $2
              LIMIT 1
            `,
            [requestedId, profile.id],
          );
          if (requestedId !== null && !existing) {
            return { notFound: true as const };
          }
          const count = await tx.queryOne<{ count: number }>(
            "SELECT COUNT(*) AS count FROM customer_addresses WHERE profile_id = $1",
            [profile.id],
          );
          const shouldBeDefault = address.isDefault || Boolean(existing?.isDefault) || Number(count?.count ?? 0) === 0;
          if (shouldBeDefault) {
            await tx.execute("UPDATE customer_addresses SET is_default = FALSE WHERE profile_id = $1", [profile.id]);
          }

          let id: number;
          if (existing) {
            const updated = await tx.queryOne<{ id: number }>(
              `
                UPDATE customer_addresses
                SET label = $1, address = $2, latitude = $3, longitude = $4, is_default = $5
                WHERE id = $6 AND profile_id = $7
                RETURNING id
              `,
              [address.label, address.address, address.latitude, address.longitude, shouldBeDefault, existing.id, profile.id],
            );
            if (!updated) {
              return { notFound: true as const };
            }
            id = updated.id;
          } else {
            const inserted = await tx.queryOne<{ id: number }>(
              `
                INSERT INTO customer_addresses (profile_id, label, address, latitude, longitude, is_default)
                VALUES ($1, $2, $3, $4, $5, $6)
                RETURNING id
              `,
              [profile.id, address.label, address.address, address.latitude, address.longitude, shouldBeDefault],
            );
            if (!inserted || !Number.isSafeInteger(inserted.id) || inserted.id < 1) {
              throw new Error("Customer address could not be created");
            }
            id = inserted.id;
          }

          await appendAuditEventInTransaction(tx, {
            actorProfileId: profile.id,
            action: existing ? "customer.address.updated" : "customer.address.created",
            entityType: "customer_address",
            entityId: id,
            before: existing ? { label: existing.label, isDefault: Boolean(existing.isDefault) } : undefined,
            after: { label: address.label, isDefault: shouldBeDefault, addressUpdated: true, mapLocationUpdated: true },
            requestId,
          });

          return {
            notFound: false as const,
            status: existing ? 200 : 201,
            selectedAddressId: id,
            data: await addressResponseWithConn(tx, profile),
          };
        });
      }

      const db = conn as D1Database;
      const existing = requestedId === null ? null : await db.prepare(`SELECT id,label,address,latitude,longitude,
        is_default AS isDefault FROM customer_addresses WHERE id=? AND profile_id=? LIMIT 1`)
        .bind(requestedId, profile.id).first<CustomerAddressRow>();
      if (requestedId !== null && !existing) {
        return { notFound: true as const };
      }
      const count = await db.prepare("SELECT COUNT(*) AS count FROM customer_addresses WHERE profile_id=?")
        .bind(profile.id).first<{ count: number }>();
      const shouldBeDefault = address.isDefault || Boolean(existing?.isDefault) || Number(count?.count ?? 0) === 0;

      let id: number;
      if (existing) {
        const statements = [];
        if (shouldBeDefault) statements.push(db.prepare("UPDATE customer_addresses SET is_default=0 WHERE profile_id=?").bind(profile.id));
        statements.push(db.prepare(`UPDATE customer_addresses SET label=?,address=?,latitude=?,longitude=?,is_default=?
          WHERE id=? AND profile_id=?`).bind(address.label, address.address, address.latitude, address.longitude, shouldBeDefault ? 1 : 0, existing.id, profile.id));
        await db.batch(statements);
        id = existing.id;
      } else {
        const statements = [];
        if (shouldBeDefault) statements.push(db.prepare("UPDATE customer_addresses SET is_default=0 WHERE profile_id=?").bind(profile.id));
        statements.push(db.prepare(`INSERT INTO customer_addresses (profile_id,label,address,latitude,longitude,is_default)
          VALUES (?,?,?,?,?,?)`).bind(profile.id, address.label, address.address, address.latitude, address.longitude, shouldBeDefault ? 1 : 0));
        const results = await db.batch(statements);
        id = Number(results.at(-1)?.meta.last_row_id);
      }
      await appendAuditEvent({
        actorProfileId: profile.id,
        action: existing ? "customer.address.updated" : "customer.address.created",
        entityType: "customer_address",
        entityId: id,
        before: existing ? { label: existing.label, isDefault: Boolean(existing.isDefault) } : undefined,
        after: { label: address.label, isDefault: shouldBeDefault, addressUpdated: true, mapLocationUpdated: true },
        requestId,
      }, db);

      return {
        notFound: false as const,
        status: existing ? 200 : 201,
        selectedAddressId: id,
        data: await addressResponseWithConn(db, profile),
      };
    });

    if (outcome.notFound) {
      return Response.json({ error: "Saved address not found" }, { status: 404 });
    }
    return Response.json(
      { saved: true, selectedAddressId: outcome.selectedAddressId, ...outcome.data },
      { status: outcome.status },
    );
  } catch (error) {
    return errorResponse(error);
  }
}

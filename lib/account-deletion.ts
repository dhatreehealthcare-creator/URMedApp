import type { DbClient, DbTransaction } from "../db/client.ts";
import { appendAuditEvent, appendAuditEventInTransaction } from "./audit.ts";

/**
 * A customer deleting their own account. Personal details and saved data are
 * removed. Orders, invoices and prescriptions are pharmacy and tax records, so
 * they stay, no longer connected to a sign-in.
 */
export class AccountDeletionError extends Error {
  readonly status: number;
  constructor(message: string, status = 409) {
    super(message);
    this.name = "AccountDeletionError";
    this.status = status;
  }
}

type Database = D1Database | DbClient;
const isPg = (db: Database): db is DbClient => "engine" in db && db.engine === "postgres";

const OPEN_ORDERS = (id: string) => `SELECT COUNT(*) AS n FROM orders
  WHERE customer_profile_id = ${id} AND (order_status NOT IN ('completed', 'cancelled') OR payment_status = 'refund_pending')`;

const REMOVE = [
  "DELETE FROM customer_addresses WHERE profile_id = ?",
  "DELETE FROM pill_reminders WHERE customer_profile_id = ?",
  "DELETE FROM refill_reminders WHERE customer_profile_id = ?",
  "DELETE FROM notification_preferences WHERE profile_id = ?",
];

export async function deleteCustomerAccount(db: Database, profile: { id: number; role: string; authUserId: string }, requestId = "") {
  if (profile.role !== "customer") throw new AccountDeletionError("Only customer accounts can be deleted here. Ask a Medby administrator.", 403);
  const placeholder = `deleted:${crypto.randomUUID()}`;
  // The sign-in id is recorded so that the login itself can also be removed from the sign-in provider.
  const audit = { actorProfileId: profile.id, action: "account.deleted", entityType: "account_profile", entityId: profile.id, after: { signInIdToRemove: profile.authUserId }, requestId };
  const anonymise = (values: string[]) => `UPDATE account_profiles SET auth_user_id = ${values[0]}, name = 'Deleted account', email = '', phone = '',
    email_verified = ${values[1]}, phone_verified = ${values[2]}, status = 'deleted', updated_at = CURRENT_TIMESTAMP
    WHERE id = ${values[3]} AND role = 'customer'`;
  const blocked = (count: unknown) => {
    if (Number(count) > 0) throw new AccountDeletionError("You have an order or refund still in progress. Delete your account after it is finished.");
  };

  if (isPg(db)) {
    await db.transaction(async (tx: DbTransaction) => {
      // Locks the account so that an order cannot be placed while it is being deleted.
      await tx.queryOne("SELECT id FROM account_profiles WHERE id = $1 FOR UPDATE", [profile.id]);
      blocked((await tx.queryOne<{ n: number }>(OPEN_ORDERS("$1"), [profile.id]))?.n);
      for (const sql of REMOVE) await tx.execute(sql.replace("?", "$1"), [profile.id]);
      await tx.execute(anonymise(["$1", "FALSE", "FALSE", "$2"]), [placeholder, profile.id]);
      await appendAuditEventInTransaction(tx, audit);
    });
    return;
  }
  blocked((await db.prepare(OPEN_ORDERS("?")).bind(profile.id).first<{ n: number }>())?.n);
  await db.batch([
    ...REMOVE.map((sql) => db.prepare(sql).bind(profile.id)),
    db.prepare(anonymise(["?", "0", "0", "?"])).bind(placeholder, profile.id),
  ]);
  await appendAuditEvent(audit, db);
}

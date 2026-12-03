import { withPgClient } from "../../../../db/client";
import { getD1 } from "../../../../db/d1";
import { resolveDomainPgConnectionString, withDomainDb } from "../../../../db/runtime";
import { errorResponse, getLocalProfile } from "../../../../lib/auth-server";
import { randomTestToken, requireIntegrationTestRequest, sha256, TEST_TOKEN_PREFIX } from "../../../../lib/test-auth";

type TestAccount = { id: number; authUserId: string; passwordSha256: string };

function bearer(request: Request) {
  const value = request.headers.get("authorization") ?? "";
  return value.startsWith("Bearer ") ? value.slice(7).trim() : "";
}

export async function POST(request: Request) {
  try {
    await requireIntegrationTestRequest(request);
    const body = await request.json() as Record<string, unknown>;
    const email = String(body.email ?? "").trim().toLowerCase().slice(0, 180);
    const password = String(body.password ?? "").slice(0, 200);
    const pgUrl = resolveDomainPgConnectionString();
    if (pgUrl) {
      return withPgClient(pgUrl, async (pgDb) => {
        const account = await pgDb.queryOne<TestAccount>(
          `
            SELECT account.id, account.password_sha256 AS "passwordSha256", profile.auth_user_id AS "authUserId"
            FROM test_accounts account
            JOIN account_profiles profile ON profile.id = account.profile_id
            WHERE account.email = $1 AND account.active = TRUE AND profile.status = 'active'
            LIMIT 1
          `,
          [email],
        );
        if (!account || await sha256(password) !== account.passwordSha256) {
          return Response.json({ error: "Test email or password is incorrect" }, { status: 401 });
        }
        const token = randomTestToken();
        const tokenHash = await sha256(token);
        const profile = await pgDb.transaction(async (tx) => {
          await tx.execute(
            "DELETE FROM test_sessions WHERE test_account_id = $1 OR expires_at <= NOW()",
            [account.id],
          );
          await tx.execute(
            `
              INSERT INTO test_sessions (test_account_id, token_hash, expires_at)
              VALUES ($1, $2, NOW() + INTERVAL '8 hours')
            `,
            [account.id, tokenHash],
          );
          return getLocalProfile(account.authUserId, { db: tx });
        });
        return Response.json({ token, profile, expiresInHours: 8 }, { headers: { "Cache-Control": "no-store" } });
      });
    }

    const db = getD1();
    const account = await db.prepare(`
      SELECT account.id, account.password_sha256 AS passwordSha256, profile.auth_user_id AS authUserId
      FROM test_accounts account JOIN account_profiles profile ON profile.id = account.profile_id
      WHERE account.email = ? AND account.active = 1 AND profile.status = 'active' LIMIT 1
    `).bind(email).first<TestAccount>();
    if (!account || await sha256(password) !== account.passwordSha256) {
      return Response.json({ error: "Test email or password is incorrect" }, { status: 401 });
    }
    const token = randomTestToken();
    const tokenHash = await sha256(token);
    await db.batch([
      db.prepare("DELETE FROM test_sessions WHERE test_account_id = ? OR datetime(expires_at) <= datetime('now')").bind(account.id),
      db.prepare(`INSERT INTO test_sessions (test_account_id, token_hash, expires_at)
        VALUES (?, ?, datetime('now', '+8 hours'))`).bind(account.id, tokenHash),
    ]);
    return Response.json({ token, profile: await getLocalProfile(account.authUserId, { db }), expiresInHours: 8 }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(request: Request) {
  try {
    await requireIntegrationTestRequest(request);
    const token = bearer(request);
    if (token.startsWith(TEST_TOKEN_PREFIX)) {
      const tokenHash = await sha256(token);
      await withDomainDb(async (conn) => {
        if ("engine" in conn && conn.engine === "postgres") {
          await conn.execute("DELETE FROM test_sessions WHERE token_hash = $1", [tokenHash]);
          return;
        }
        await (conn as D1Database).prepare("DELETE FROM test_sessions WHERE token_hash = ?").bind(tokenHash).run();
      });
    }
    return Response.json({ signedOut: true });
  } catch (error) {
    return errorResponse(error);
  }
}

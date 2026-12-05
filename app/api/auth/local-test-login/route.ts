import { resolveDomainPgConnectionString } from "../../../../db/runtime";
import { getRuntimeEnv } from "../../../../lib/runtime-env";
import { isSameOriginLocalTestRequest, TEST_AUTH_HEADER } from "../../../../lib/test-auth";
import { DELETE as revokeTestSession, POST as createTestSession } from "../test-login/route";

function localRequest(request: Request) {
  if (!isSameOriginLocalTestRequest(request) || !resolveDomainPgConnectionString()) {
    return null;
  }
  const secret = getRuntimeEnv().INTEGRATION_TEST_AUTH_SECRET;
  if (!secret) return null;
  const headers = new Headers(request.headers);
  headers.set(TEST_AUTH_HEADER, secret);
  return headers;
}

export async function POST(request: Request) {
  const headers = localRequest(request);
  if (!headers) return new Response("Not found", { status: 404 });
  const body = await request.text();
  if (body.length > 4096) return new Response("Request too large", { status: 413 });
  return createTestSession(new Request(request.url, { method: "POST", headers, body }));
}

export async function DELETE(request: Request) {
  const headers = localRequest(request);
  if (!headers) return new Response("Not found", { status: 404 });
  return revokeTestSession(new Request(request.url, { method: "DELETE", headers }));
}

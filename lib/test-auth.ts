import { getRuntimeEnv, type UrmedRuntimeEnv } from "./runtime-env.ts";

export const TEST_TOKEN_PREFIX = "urmed_test_";
export const TEST_AUTH_HEADER = "x-urmed-integration-key";

export function isTestAuthenticationEnabled(env: UrmedRuntimeEnv = getRuntimeEnv()) {
  return env.APP_STAGE?.trim().toLowerCase() === "integration"
    && (env.INTEGRATION_TEST_AUTH_SECRET?.trim().length ?? 0) >= 32;
}

/** Browser access to test accounts is restricted to an explicit local integration runtime. */
export function isLocalTestAuthenticationEnabled(request: Request, env: UrmedRuntimeEnv = getRuntimeEnv()) {
  if (!isTestAuthenticationEnabled(env) || env.URMED_LOCAL_TEST_AUTH?.trim() !== "1") return false;
  if (!/^(1|true)$/i.test(env.URMED_USE_POSTGRES?.trim() ?? "")) return false;
  const pgUrl = env.URMED_PG_DATABASE_URL?.trim() || env.DATABASE_URL?.trim();
  if (!pgUrl) return false;
  let databaseHostname: string;
  try { databaseHostname = new URL(pgUrl).hostname; }
  catch { return false; }
  if (!["localhost", "127.0.0.1", "[::1]", "::1"].includes(databaseHostname)) return false;
  const hostname = new URL(request.url).hostname;
  return ["localhost", "127.0.0.1", "[::1]", "::1"].includes(hostname);
}

export function isSameOriginLocalTestRequest(request: Request) {
  if (!isLocalTestAuthenticationEnabled(request)) return false;
  const origin = request.headers.get("origin");
  const site = request.headers.get("sec-fetch-site");
  return origin === new URL(request.url).origin && (!site || site === "same-origin");
}

export async function requireIntegrationTestRequest(request: Request) {
  const env = getRuntimeEnv();
  const expected = env.INTEGRATION_TEST_AUTH_SECRET?.trim() ?? "";
  const supplied = request.headers.get(TEST_AUTH_HEADER)?.trim() ?? "";
  if (!isTestAuthenticationEnabled(env) || !supplied) {
    throw new Response("Not found", { status: 404 });
  }
  const [expectedHash, suppliedHash] = await Promise.all([sha256(expected), sha256(supplied)]);
  let mismatch = expectedHash.length ^ suppliedHash.length;
  for (let index = 0; index < expectedHash.length; index += 1) {
    mismatch |= expectedHash.charCodeAt(index) ^ suppliedHash.charCodeAt(index);
  }
  if (mismatch !== 0) throw new Response("Not found", { status: 404 });
}

export async function sha256(value: string) {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function randomTestToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const encoded = btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
  return `${TEST_TOKEN_PREFIX}${encoded}`;
}

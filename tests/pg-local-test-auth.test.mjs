import assert from "node:assert/strict";
import { test } from "node:test";
import { isLocalTestAuthenticationEnabled, isSameOriginLocalTestRequest } from "../lib/test-auth.ts";

const local = "http://127.0.0.1:5175/api/auth/local-test-login";
const env = {
  APP_STAGE: "integration",
  URMED_LOCAL_TEST_AUTH: "1",
  INTEGRATION_TEST_AUTH_SECRET: "x".repeat(48),
  URMED_USE_POSTGRES: "1",
  DATABASE_URL: "postgresql://fixture:fixture@127.0.0.1:55432/fixture",
};

test("local browser test auth requires all isolation gates", () => {
  const request = new Request(local);
  assert.equal(isLocalTestAuthenticationEnabled(request, env), true);
  assert.equal(isLocalTestAuthenticationEnabled(request, { ...env, APP_STAGE: "production" }), false);
  assert.equal(isLocalTestAuthenticationEnabled(request, { ...env, URMED_LOCAL_TEST_AUTH: "" }), false);
  assert.equal(isLocalTestAuthenticationEnabled(request, { ...env, INTEGRATION_TEST_AUTH_SECRET: "short" }), false);
  assert.equal(isLocalTestAuthenticationEnabled(request, { ...env, URMED_USE_POSTGRES: "0" }), false);
  assert.equal(isLocalTestAuthenticationEnabled(request, { ...env, DATABASE_URL: "postgresql://fixture:fixture@db.example/fixture" }), false);
  assert.equal(isLocalTestAuthenticationEnabled(new Request("https://app.example/api/auth/local-test-login"), env), false);
});

test("local browser test auth rejects cross-origin requests", () => {
  const previous = globalThis.__URMED_RUNTIME__;
  globalThis.__URMED_RUNTIME__ = env;
  try {
    assert.equal(isSameOriginLocalTestRequest(new Request(local, { headers: { origin: "http://127.0.0.1:5175" } })), true);
    assert.equal(isSameOriginLocalTestRequest(new Request(local)), false);
    assert.equal(isSameOriginLocalTestRequest(new Request(local, { headers: { origin: "https://other.example" } })), false);
    assert.equal(isSameOriginLocalTestRequest(new Request(local, { headers: { origin: "http://127.0.0.1:5175", "sec-fetch-site": "cross-site" } })), false);
  } finally {
    if (previous === undefined) delete globalThis.__URMED_RUNTIME__;
    else globalThis.__URMED_RUNTIME__ = previous;
  }
});

import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("there is one shop and one prescription flow", () => {
  for (const file of ["live-marketplace.tsx", "prescription-center.tsx", "customer-cart.module.css"]) {
    assert.ok(!existsSync(new URL(`../app/${file}`, import.meta.url)), file);
  }
});

test("no page links to the removed shop", () => {
  const files = [...readdirSync("app").filter((name) => name.endsWith(".tsx")).map((name) => `../app/${name}`), "../app/search/page.tsx"];
  for (const file of files) assert.doesNotMatch(read(file), /section=orders|section=prescriptions/, file);
});

test("both sign-in screens send password reset links to the page that can reset", () => {
  assert.match(read("../app/auth-panel.tsx"), /accountAccessPaths\(role\)\.resetPassword/);
  assert.match(read("../app/account-access.tsx"), /resetPasswordForEmail\(email\.trim\(\), \{\s*redirectTo: new URL\(paths\.resetPassword/);
});

test("an unverified customer login sends a new verification link, as required", () => {
  const login = read("../app/account-access.tsx");
  const branch = login.slice(login.indexOf("email not confirmed"), login.indexOf("paths.verificationPending);"));
  assert.match(branch, /customerVerificationReturnUrl/);
  assert.match(branch, /auth\.resend\(\{ type: "signup"/);
  assert.doesNotMatch(branch, /if \(role === "vendor"\) \{/);
});

test("the reminder form is not read after the request returns", () => {
  assert.doesNotMatch(read("../app/operations-centers.tsx"), /if\(ok\)event\.currentTarget\.reset/);
});

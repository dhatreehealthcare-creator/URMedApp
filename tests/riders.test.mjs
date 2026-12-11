import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { claimRiderInvite, parseRiderInput } from "../lib/riders.ts";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const input = { name: "  Ravi   Kumar ", email: " Ravi@Example.com ", phone: "+91 98765 43210", vehicleType: "bike", vehicleNumber: "ts09ab1234" };

test("rider details are cleaned and checked", () => {
  assert.deepEqual(parseRiderInput(input), { name: "Ravi Kumar", email: "ravi@example.com", phone: "9876543210", vehicleType: "bike", vehicleNumber: "TS09AB1234", licenceNumber: "" });
  for (const bad of [{ name: "" }, { email: "not-an-email" }, { phone: "12345" }, { vehicleType: "rocket" }]) {
    assert.throws(() => parseRiderInput({ ...input, ...bad }), undefined, JSON.stringify(bad));
  }
});

// Just enough of account_profiles, behind the part of D1 the linking uses.
function database() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE account_profiles (id INTEGER PRIMARY KEY, auth_user_id TEXT, role TEXT, email TEXT, status TEXT, updated_at TEXT)");
  db.exec(`INSERT INTO account_profiles VALUES (1,'rider-invite:a','delivery','ravi@example.com','active',''),
    (2,'rider-invite:b','delivery','paused@example.com','suspended',''),
    (3,'real-user','delivery','taken@example.com','active',''),
    (4,'rider-invite:c','admin','boss@example.com','active','')`);
  return {
    prepare: (sql) => ({ bind: (...values) => ({ first: async () => db.prepare(sql).get(...values) ?? null }) }),
    owner: (id) => db.prepare("SELECT auth_user_id AS owner FROM account_profiles WHERE id = ?").get(id).owner,
  };
}
const signIn = (email, confirmed = true, id = "new-user") => ({ id, email, email_confirmed_at: confirmed ? "2026-01-01T00:00:00Z" : null });

test("only a verified email can claim an invitation", async () => {
  const db = database();
  assert.equal(await claimRiderInvite(db, signIn("ravi@example.com", false)), false);
  assert.equal(db.owner(1), "rider-invite:a");
  assert.equal(await claimRiderInvite(db, signIn("RAVI@example.com")), true);
  assert.equal(db.owner(1), "new-user");
});

test("an invitation cannot be taken over, and only riders can be claimed", async () => {
  const db = database();
  for (const [email, id] of [["paused@example.com", 2], ["taken@example.com", 3], ["boss@example.com", 4]]) {
    const before = db.owner(id);
    assert.equal(await claimRiderInvite(db, signIn(email)), false, email);
    assert.equal(db.owner(id), before, email);
  }
  assert.equal(await claimRiderInvite(db, signIn("stranger@example.com")), false);
});

test("only administrators can manage riders, and no password passes through the app", () => {
  const route = read("../app/api/admin/riders/route.ts");
  assert.equal(route.match(/requireLocalProfile\(request, \["admin"\]\)/g).length, 3);
  assert.doesNotMatch(route + read("../app/admin-riders.tsx"), /type="password"|password:/i);
});

test("the browser screen imports nothing that touches the database", () => {
  assert.doesNotMatch(read("../app/admin-riders.tsx"), /from "\.\.\/lib\/riders"/);
  assert.doesNotMatch(read("../lib/rider-types.ts"), /^import /m);
});

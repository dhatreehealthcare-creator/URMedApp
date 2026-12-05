// Small, idempotent local acceptance baseline. Never run against a remote database.
// The fixture creates test identities, one approved pharmacy, one draft pharmacy,
// one OTC product/batch and the minimum location/address/master records needed to
// begin real UI/API journeys. It does not create orders, payments, GL or audit rows.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import pg from "pg";

const prefix = "pglocal01";
const variables = Object.fromEntries(readFileSync(".dev.vars", "utf8").split(/\r?\n/)
  .map((line) => line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/))
  .filter(Boolean)
  .map((match) => [match[1], match[2].replace(/^['"]|['"]$/g, "")]));
const connectionString = variables.URMED_PG_DATABASE_URL || variables.DATABASE_URL;
if (!/^(1|true)$/i.test(variables.URMED_USE_POSTGRES ?? "") || !connectionString) {
  throw new Error("Explicit local PostgreSQL configuration is required");
}
const target = new URL(connectionString);
if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(target.hostname)) {
  throw new Error("Refusing a non-loopback PostgreSQL target");
}
if (variables.APP_STAGE !== "integration" || variables.URMED_LOCAL_TEST_AUTH !== "1") {
  throw new Error("Local integration authentication must be explicitly enabled");
}
const password = variables.URMED_LOCAL_FIXTURE_PASSWORD ?? "";
if (password.length < 24) throw new Error("A strong ignored local fixture password is required");
const passwordSha256 = createHash("sha256").update(password).digest("hex");

const actors = [
  ["admin", "admin", "PG Local Admin", "9000001001"],
  ["customer", "customer", "PG Local Customer", "9000001002"],
  ["other-customer", "customer", "PG Local Other Customer", "9000001003"],
  ["vendor", "vendor", "PG Local Pharmacy Owner", "9000001004"],
  ["draft-vendor", "vendor", "PG Local Draft Owner", "9000001005"],
  ["rider", "delivery", "PG Local Rider", "9000001006"],
];

const db = new pg.Client({ connectionString });
await db.connect();
try {
  await db.query("BEGIN");
  await db.query("SET LOCAL search_path = public");
  await db.query("SELECT pg_advisory_xact_lock(895121, 4)");
  const identity = (await db.query("SELECT current_database() AS database, current_schema() AS schema")).rows[0];
  if (identity.database !== decodeURIComponent(target.pathname.slice(1)) || identity.schema !== "public") {
    throw new Error("Local database identity mismatch");
  }
  const gl = (await db.query("SELECT COUNT(*)::int AS n FROM accounting_cutover_configs WHERE gl_enabled = TRUE OR cutover_date IS NOT NULL")).rows[0].n;
  const journals = (await db.query("SELECT COUNT(*)::int AS n FROM journal_entries")).rows[0].n;
  if (gl !== 0 || journals !== 0) throw new Error("GL or T0 is active; fixture seed refused");
  const requiredViews = ["sellable_inventory", "vendor_compliance_summary", "inventory_alerts", "v_cod_rider_custody_summary", "v_razorpay_clearing_reconciliation"];
  for (const name of requiredViews) {
    if (!(await db.query("SELECT to_regclass($1) AS relation", [`public.${name}`])).rows[0].relation) {
      throw new Error(`Required PostgreSQL view ${name} is missing`);
    }
  }

  const profileIds = new Map();
  for (const [slug, role, name, phone] of actors) {
    const authUserId = `test:${prefix}:${slug}`;
    const email = `${prefix}-${slug}@urmed.test`;
    let profile = (await db.query("SELECT id, role, name, email, phone, status FROM account_profiles WHERE auth_user_id = $1", [authUserId])).rows[0];
    if (!profile) {
      profile = (await db.query(
        "INSERT INTO account_profiles (auth_user_id,role,name,email,phone,email_verified,phone_verified,status) VALUES ($1,$2,$3,$4,$5,TRUE,TRUE,'active') RETURNING id,role,name,email,phone,status",
        [authUserId, role, name, email, phone],
      )).rows[0];
    }
    if (profile.role !== role || profile.name !== name || profile.email !== email || profile.phone !== phone || profile.status !== "active") {
      throw new Error(`Existing ${slug} fixture profile differs; refusing overwrite`);
    }
    profileIds.set(slug, profile.id);
    let account = (await db.query("SELECT profile_id,email,phone,password_sha256,active FROM test_accounts WHERE email=$1", [email])).rows[0];
    if (!account) {
      account = (await db.query(
        "INSERT INTO test_accounts (profile_id,email,phone,email_confirmed,phone_confirmed,password_sha256,active) VALUES ($1,$2,$3,TRUE,TRUE,$4,TRUE) RETURNING profile_id,email,phone,password_sha256,active",
        [profile.id, email, phone, passwordSha256],
      )).rows[0];
    }
    if (String(account.profile_id) !== String(profile.id) || account.email !== email || account.phone !== phone || account.password_sha256 !== passwordSha256 || !account.active) {
      throw new Error(`Existing ${slug} fixture account differs; refusing overwrite`);
    }
  }

  async function ensureOne(selectSql, selectParams, insertSql, insertParams, validate) {
    let row = (await db.query(selectSql, selectParams)).rows[0];
    if (!row) row = (await db.query(insertSql, insertParams)).rows[0];
    if (!row || !validate(row)) throw new Error("Existing fixture dependency differs; refusing overwrite");
    return row;
  }

  const vendor = await ensureOne(
    "SELECT id,profile_id,registration_status,approval_status,compliance_status FROM vendors WHERE profile_id=$1", [profileIds.get("vendor")],
    "INSERT INTO vendors (profile_id,business_name,owner_name,phone,email,registration_status,approval_status,compliance_status,home_delivery) VALUES ($1,'PG Local Test Pharmacy','PG Local Pharmacy Owner','9000001004',$2,'submitted','approved','verified',TRUE) RETURNING id,profile_id,registration_status,approval_status,compliance_status",
    [profileIds.get("vendor"), `${prefix}-vendor@urmed.test`],
    (r) => String(r.profile_id) === String(profileIds.get("vendor")) && r.registration_status === "submitted" && r.approval_status === "approved" && r.compliance_status === "verified",
  );
  await ensureOne(
    "SELECT id,profile_id,registration_status,approval_status,compliance_status FROM vendors WHERE profile_id=$1", [profileIds.get("draft-vendor")],
    "INSERT INTO vendors (profile_id,business_name,owner_name,phone,email) VALUES ($1,'PG Local Draft Pharmacy','PG Local Draft Owner','9000001005',$2) RETURNING id,profile_id,registration_status,approval_status,compliance_status",
    [profileIds.get("draft-vendor"), `${prefix}-draft-vendor@urmed.test`],
    (r) => String(r.profile_id) === String(profileIds.get("draft-vendor")) && r.registration_status === "draft",
  );
  await ensureOne(
    "SELECT id,vendor_id,verification_status FROM vendor_licences WHERE licence_number=$1", [`${prefix.toUpperCase()}-LIC`],
    "INSERT INTO vendor_licences (vendor_id,licence_number,form_type,issuing_authority,valid_from,valid_until,verification_status) VALUES ($1,$2,'Form 20/21','PG Local Test Authority',CURRENT_DATE-1,CURRENT_DATE+730,'verified') RETURNING id,vendor_id,verification_status",
    [vendor.id, `${prefix.toUpperCase()}-LIC`],
    (r) => String(r.vendor_id) === String(vendor.id) && r.verification_status === "verified",
  );
  await ensureOne(
    "SELECT id,vendor_id,verification_status,active FROM pharmacists WHERE registration_number=$1", [`${prefix.toUpperCase()}-PHARM`],
    "INSERT INTO pharmacists (vendor_id,profile_id,full_name,council_name,registration_number,valid_from,valid_until,verification_status,active) VALUES ($1,$2,'PG Local Pharmacist','PG Local Test Council',$3,CURRENT_DATE-1,CURRENT_DATE+730,'verified',TRUE) RETURNING id,vendor_id,verification_status,active",
    [vendor.id, profileIds.get("vendor"), `${prefix.toUpperCase()}-PHARM`],
    (r) => String(r.vendor_id) === String(vendor.id) && r.verification_status === "verified" && r.active,
  );
  await ensureOne(
    "SELECT id,vendor_id,publication_status FROM vendor_public_locations WHERE vendor_id=$1", [vendor.id],
    "INSERT INTO vendor_public_locations (vendor_id,label,address,latitude,longitude,pickup_enabled,service_enabled,service_radius_km,publication_status,publication_consent_at,published_at) VALUES ($1,'PG Local Pickup','Test Road, Hyderabad','17.431800','78.407300',TRUE,TRUE,5,'published',NOW(),NOW()) RETURNING id,vendor_id,publication_status",
    [vendor.id],
    (r) => String(r.vendor_id) === String(vendor.id) && r.publication_status === "published",
  );
  await ensureOne(
    "SELECT id,profile_id,address FROM customer_addresses WHERE profile_id=$1 AND label='PG Local Home'", [profileIds.get("customer")],
    "INSERT INTO customer_addresses (profile_id,label,address,latitude,longitude,is_default) VALUES ($1,'PG Local Home','Test Road, Hyderabad','17.432000','78.408000',TRUE) RETURNING id,profile_id,address",
    [profileIds.get("customer")],
    (r) => String(r.profile_id) === String(profileIds.get("customer")) && r.address === "Test Road, Hyderabad",
  );
  await ensureOne(
    "SELECT id,profile_id FROM delivery_agents WHERE profile_id=$1", [profileIds.get("rider")],
    "INSERT INTO delivery_agents (profile_id,availability_status) VALUES ($1,'available') RETURNING id,profile_id", [profileIds.get("rider")],
    (r) => String(r.profile_id) === String(profileIds.get("rider")),
  );
  const category = await ensureOne(
    "SELECT id,name,status FROM categories WHERE name=$1", ["PG Local Test Health"],
    "INSERT INTO categories (name,status) VALUES ('PG Local Test Health','active') RETURNING id,name,status", [],
    (r) => r.name === "PG Local Test Health" && r.status === "active",
  );
  const dosage = await ensureOne(
    "SELECT id,code,slug,status FROM dosage_forms WHERE code=$1", ["PGLOCAL01TAB"],
    "INSERT INTO dosage_forms (code,slug,name,status,sort_order) VALUES ('PGLOCAL01TAB','pglocal01-tablet','PG Local Tablet','active',9001) RETURNING id,code,slug,status", [],
    (r) => r.code === "PGLOCAL01TAB" && r.slug === "pglocal01-tablet" && r.status === "active",
  );
  const productName = "PG Local Acceptance OTC Tablet";
  let product = (await db.query("SELECT id,name,source,governance_status,active FROM products WHERE normalized_name=$1", [productName.toLowerCase()])).rows[0];
  if (!product) {
    const id = (await db.query("SELECT nextval(pg_get_serial_sequence('products','id')) AS id")).rows[0].id;
    product = (await db.query(
      "INSERT INTO products (id,legacy_id,category_id,display_category_id,name,normalized_name,manufacturer,dosage_form_id,strength_value,strength_unit,pack_type,pack_size_value,pack_size_unit,dispensing_uom,normalized_generic_name,normalized_trade_name,generic_name,trade_name,prescription_required,gst_percent,hsn_code,product_information,governance_status,active,source) VALUES ($1,$1,$2,$2,$3,$4,'PG Local Mock Manufacturer',$5,'500','mg','Strip','10','tablet','tablet','pg local ingredient','pg local acceptance otc tablet','PG Local Ingredient',$3,FALSE,12,'30049099','Synthetic acceptance fixture','approved',TRUE,'local_acceptance_fixture') RETURNING id,name,source,governance_status,active",
      [id, category.id, productName, productName.toLowerCase(), dosage.id],
    )).rows[0];
  }
  if (product.name !== productName || product.source !== "local_acceptance_fixture" || product.governance_status !== "approved" || !product.active) {
    throw new Error("Existing product differs from fixture; refusing overwrite");
  }
  const inventory = await ensureOne(
    "SELECT id,vendor_id,product_id,quantity,reserved_quantity,batch_number FROM pharmacy_inventory WHERE batch_number=$1", [`${prefix.toUpperCase()}-BATCH`],
    "INSERT INTO pharmacy_inventory (vendor_id,product_id,batch_number,expiry_date,purchase_price_paise,sale_price_paise,quantity,gst_percent,reorder_level,quarantine_status,active) VALUES ($1,$2,$3,CURRENT_DATE+730,6000,10000,20,12,5,'available',TRUE) RETURNING id,vendor_id,product_id,quantity,reserved_quantity,batch_number",
    [vendor.id, product.id, `${prefix.toUpperCase()}-BATCH`],
    (r) => String(r.vendor_id) === String(vendor.id) && String(r.product_id) === String(product.id) && r.batch_number === `${prefix.toUpperCase()}-BATCH` && Number(r.quantity) >= 0 && Number(r.reserved_quantity) <= Number(r.quantity),
  );
  const eligible = (await db.query("SELECT COUNT(*)::int AS n FROM sellable_inventory WHERE id=$1", [inventory.id])).rows[0].n;
  const operational = (await db.query("SELECT COUNT(*)::int AS n FROM vendors v WHERE v.id=$1 AND v.registration_status='submitted' AND v.approval_status='approved' AND v.compliance_status='verified' AND EXISTS (SELECT 1 FROM vendor_licences l WHERE l.vendor_id=v.id AND l.verification_status='verified' AND CURRENT_DATE BETWEEN l.valid_from AND l.valid_until) AND EXISTS (SELECT 1 FROM pharmacists p WHERE p.vendor_id=v.id AND p.verification_status='verified' AND p.active=TRUE)", [vendor.id])).rows[0].n;
  if (eligible !== 1 || operational !== 1) throw new Error("Fixture vendor/product is not operational and sellable");
  await db.query("COMMIT");
  console.log(JSON.stringify({ database: identity.database, fixture: prefix, testAccounts: actors.length, approvedVendor: 1, draftVendor: 1, products: 1, inventoryBatches: 1, sellable: eligible, glEnabledOrT0Rows: gl, journals }, null, 2));
} catch (error) {
  await db.query("ROLLBACK").catch(() => {});
  throw error;
} finally {
  await db.end();
}

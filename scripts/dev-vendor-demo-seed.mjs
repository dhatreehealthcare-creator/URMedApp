// Local-only demo data for visually verifying the vendor module screens against mockups.
// Scoped entirely to the existing pglocal01 fixture vendor (id 22). Idempotent: deletes and
// re-inserts rows tagged with the DEMO- prefix so re-runs don't duplicate data.
// Refuses to run against anything but a loopback local PostgreSQL in the integration stage.
import { readFileSync } from "node:fs";
import pg from "pg";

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

const db = new pg.Client({ connectionString });
await db.connect();

function daysAgo(n) {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return d;
}

try {
  await db.query("BEGIN");
  await db.query("SET LOCAL search_path = public");
  await db.query("SELECT pg_advisory_xact_lock(895121, 5)");

  const vendor = (await db.query(
    "SELECT id, profile_id FROM vendors WHERE profile_id = (SELECT id FROM account_profiles WHERE auth_user_id = 'test:pglocal01:vendor')",
  )).rows[0];
  if (!vendor) throw new Error("pglocal01 vendor fixture is missing; run scripts/pg-local-seed-acceptance.mjs first");
  const vendorId = vendor.id;
  const vendorProfileId = vendor.profile_id;

  // --- categories & dosage forms -------------------------------------------------
  const categories = {};
  for (const name of ["Pain Relief", "Antibiotics", "Vitamins & Supplements", "Diabetes Care", "Cold & Cough"]) {
    let row = (await db.query("SELECT id FROM categories WHERE name = $1", [name])).rows[0];
    if (!row) {
      row = (await db.query("INSERT INTO categories (name, status) VALUES ($1,'active') RETURNING id", [name])).rows[0];
    }
    categories[name] = row.id;
  }

  const dosageForms = {};
  let dosageSortOrder = 9100;
  for (const [code, slug, name] of [
    ["DEMO-TAB", "demo-tablet", "Demo Tablet"],
    ["DEMO-CAP", "demo-capsule", "Demo Capsule"],
    ["DEMO-SYR", "demo-syrup", "Demo Syrup"],
    ["DEMO-INJ", "demo-injection", "Demo Injection"],
  ]) {
    let row = (await db.query("SELECT id FROM dosage_forms WHERE code = $1", [code])).rows[0];
    if (!row) {
      row = (await db.query(
        "INSERT INTO dosage_forms (code, slug, name, status, sort_order) VALUES ($1,$2,$3,'active',$4) RETURNING id",
        [code, slug, name, dosageSortOrder],
      )).rows[0];
    }
    dosageSortOrder += 1;
    dosageForms[code] = row.id;
  }

  // --- products --------------------------------------------------------------------
  const productDefs = [
    ["DEMO Paracetamol 500mg", "Pain Relief", "DEMO-TAB", false, 12, "30049099"],
    ["DEMO Ibuprofen 400mg", "Pain Relief", "DEMO-TAB", false, 12, "30049099"],
    ["DEMO Amoxicillin 250mg", "Antibiotics", "DEMO-CAP", true, 12, "30041020"],
    ["DEMO Azithromycin 500mg", "Antibiotics", "DEMO-TAB", true, 12, "30041020"],
    ["DEMO Vitamin C 500mg", "Vitamins & Supplements", "DEMO-TAB", false, 5, "21069099"],
    ["DEMO Multivitamin Syrup", "Vitamins & Supplements", "DEMO-SYR", false, 5, "21069099"],
    ["DEMO Metformin 500mg", "Diabetes Care", "DEMO-TAB", true, 12, "30049099"],
    ["DEMO Insulin Glargine Injection", "Diabetes Care", "DEMO-INJ", true, 5, "30043190"],
    ["DEMO Cetirizine 10mg", "Cold & Cough", "DEMO-TAB", false, 12, "30049099"],
    ["DEMO Cough Syrup", "Cold & Cough", "DEMO-SYR", false, 12, "30049099"],
  ];
  const products = [];
  for (const [name, category, dosageCode, rxRequired, gst, hsn] of productDefs) {
    const normalized = name.toLowerCase();
    let product = (await db.query("SELECT id FROM products WHERE normalized_name = $1", [normalized])).rows[0];
    if (!product) {
      const id = (await db.query("SELECT nextval(pg_get_serial_sequence('products','id')) AS id")).rows[0].id;
      product = (await db.query(
        `INSERT INTO products (
          id, legacy_id, category_id, display_category_id, name, normalized_name, manufacturer,
          dosage_form_id, strength_value, strength_unit, pack_type, pack_size_value, pack_size_unit,
          dispensing_uom, normalized_generic_name, normalized_trade_name, generic_name, trade_name,
          prescription_required, gst_percent, hsn_code, product_information, governance_status, active, source
        ) VALUES (
          $1,$1,$2,$2,$3,$4,'Demo Pharma Ltd',$5,'500','mg','Strip','10','tablet','tablet',
          $6,$4,$3,$3,$7,$8,$9,'Demo seed fixture product','approved',TRUE,'local_demo_fixture'
        ) RETURNING id`,
        [id, categories[category], name, normalized, dosageForms[dosageCode], normalized, rxRequired, gst, hsn],
      )).rows[0];
    }
    products.push({ id: product.id, name, rxRequired });
  }

  // --- inventory: clear and reseed demo batches -----------------------------------
  await db.query("DELETE FROM pharmacy_inventory WHERE vendor_id = $1 AND batch_number LIKE 'DEMO-%'", [vendorId]);
  const inventoryRows = [
    // [productIdx, batch, qty, reorderLevel, expiryDaysFromNow, purchasePaise, salePaise, mrpPaise]
    [0, "DEMO-BATCH-001", 480, 50, 400, 150, 220, 250],
    [1, "DEMO-BATCH-002", 320, 40, 365, 180, 260, 300],
    [2, "DEMO-BATCH-003", 12, 50, 300, 400, 600, 650],   // low stock
    [3, "DEMO-BATCH-004", 200, 30, 20, 500, 750, 800],   // near expiry
    [4, "DEMO-BATCH-005", 600, 100, 500, 100, 150, 180],
    [5, "DEMO-BATCH-006", 90, 20, 10, 300, 450, 500],    // near expiry
    [6, "DEMO-BATCH-007", 8, 40, 450, 250, 380, 420],    // low stock
    [7, "DEMO-BATCH-008", 60, 15, 180, 2000, 2800, 3000],
    [8, "DEMO-BATCH-009", 0, 30, 400, 120, 190, 220],    // out of stock
    [9, "DEMO-BATCH-010", 150, 25, -5, 140, 210, 240],   // expired
  ];
  const inventoryIds = [];
  for (const [productIdx, batch, qty, reorder, expiryDays, purchasePaise, salePaise, mrpPaise] of inventoryRows) {
    const row = (await db.query(
      `INSERT INTO pharmacy_inventory (
        vendor_id, product_id, batch_number, expiry_date, purchase_price_paise, sale_price_paise,
        mrp_paise, quantity, gst_percent, reorder_level, quarantine_status, active
      ) VALUES ($1,$2,$3,CURRENT_DATE + $4::integer, $5,$6,$7,$8,12,$9,'available',TRUE) RETURNING id`,
      [vendorId, products[productIdx].id, batch, expiryDays, purchasePaise, salePaise, mrpPaise, qty, reorder],
    )).rows[0];
    inventoryIds.push({ id: row.id, productIdx, batch, qty, expiryDays });
  }
  // Only batches with stock that is not expired and not zero are safe to reference from orders.
  const sellableInventoryIds = inventoryIds.filter((inv) => inv.qty > 0 && inv.expiryDays >= 1);

  // --- orders: clear and reseed 45 days of demo orders -----------------------------
  await db.query(
    "DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE vendor_id = $1 AND order_number LIKE 'DEMO-%')",
    [vendorId],
  );
  await db.query("DELETE FROM orders WHERE vendor_id = $1 AND order_number LIKE 'DEMO-%'", [vendorId]);

  const statusCycle = [
    ["completed", "paid", "delivered"],
    ["completed", "paid", "delivered"],
    ["completed", "paid", "delivered"],
    ["processing", "paid", "out_for_delivery"],
    ["confirmed", "paid", "awaiting_confirmation"],
    ["cancelled", "refunded", "cancelled"],
  ];
  let orderSeq = 1;
  for (let day = 44; day >= 0; day -= 1) {
    const ordersToday = 1 + ((day * 7) % 4); // 1-4 orders/day, deterministic
    for (let k = 0; k < ordersToday; k += 1) {
      const cycle = statusCycle[(day + k) % statusCycle.length];
      const orderNumber = `DEMO-ORD-${String(orderSeq).padStart(4, "0")}`;
      orderSeq += 1;
      const createdAt = daysAgo(day);
      createdAt.setHours(9 + ((day + k) % 10), (k * 17) % 60, 0, 0);
      const lineItemCount = 1 + ((day + k) % 3);
      let subtotal = 0;
      const lines = [];
      for (let li = 0; li < lineItemCount; li += 1) {
        const inv = sellableInventoryIds[(day + k + li) % sellableInventoryIds.length];
        const product = products[inv.productIdx];
        const qty = 1 + ((day + k + li) % 3);
        const unitPricePaise = 150 + ((inv.productIdx * 37) % 400);
        const lineTotal = qty * unitPricePaise;
        subtotal += lineTotal;
        lines.push({ inv, product, qty, unitPricePaise, lineTotal });
      }
      const taxPaise = Math.round(subtotal * 0.12);
      const deliveryFeePaise = cycle[2] === "delivered" || cycle[2] === "out_for_delivery" ? 3000 : 0;
      const totalPaise = subtotal + taxPaise + deliveryFeePaise;
      const order = (await db.query(
        `INSERT INTO orders (
          order_number, customer_profile_id, vendor_id, order_type, subtotal_paise, tax_paise,
          delivery_fee_paise, total_paise, payment_method, payment_status, delivery_method,
          order_status, delivery_status, customer_name, customer_phone, delivery_address,
          created_at, updated_at, delivered_at
        ) VALUES (
          $1,$2,$3,'online',$4,$5,$6,$7,'upi',$8,'home_delivery',$9,$10,$11,$12,'Demo Address, Hyderabad',
          $13,$13,$14
        ) RETURNING id`,
        [
          orderNumber, vendorProfileId, vendorId, subtotal, taxPaise, deliveryFeePaise, totalPaise,
          cycle[1], cycle[0], cycle[2], `Demo Customer ${1 + ((day + k) % 6)}`, `90000${String(10000 + ((day + k) % 9000)).slice(-5)}`,
          createdAt.toISOString(), cycle[2] === "delivered" ? createdAt.toISOString() : null,
        ],
      )).rows[0];
      for (const line of lines) {
        const taxable = line.lineTotal;
        const cgst = Math.round(taxable * 0.06);
        const sgst = Math.round(taxable * 0.06);
        await db.query(
          `INSERT INTO order_items (
            order_id, inventory_id, product_id, product_name, batch_number, quantity, paid_quantity,
            free_quantity, unit_price_paise, gst_percent, hsn_code, taxable_paise, cgst_paise, sgst_paise,
            igst_paise, discount_paise, line_total_paise, unit_cost_paise, cost_paise
          ) VALUES ($1,$2,$3,$4,$5,$6,$6,0,$7,12,'30049099',$8,$9,$10,0,0,$11,$7,$11)`,
          [order.id, line.inv.id, line.product.id, line.product.name, line.inv.batch,
            line.qty, line.unitPricePaise, taxable, cgst, sgst, taxable + cgst + sgst],
        );
      }
    }
  }

  // --- suppliers & purchase orders --------------------------------------------------
  await db.query(
    "DELETE FROM supplier_payments WHERE vendor_id = $1 AND payment_number LIKE 'DEMO-%'",
    [vendorId],
  );
  await db.query(
    "DELETE FROM purchase_receipts WHERE vendor_id = $1 AND receipt_number LIKE 'DEMO-%'",
    [vendorId],
  );
  await db.query(
    "DELETE FROM purchase_order_items WHERE purchase_order_id IN (SELECT id FROM purchase_orders WHERE vendor_id = $1 AND purchase_number LIKE 'DEMO-%')",
    [vendorId],
  );
  await db.query("DELETE FROM purchase_orders WHERE vendor_id = $1 AND purchase_number LIKE 'DEMO-%'", [vendorId]);
  await db.query("DELETE FROM suppliers WHERE vendor_id = $1 AND business_name LIKE 'DEMO %'", [vendorId]);

  const suppliers = [];
  for (const name of ["DEMO MedSupply Distributors", "DEMO Wellness Wholesalers"]) {
    const row = (await db.query(
      `INSERT INTO suppliers (vendor_id, business_name, contact_name, phone, email, address, gst_number, drug_licence_number, status)
       VALUES ($1,$2,'Demo Contact','9000009999','demo-supplier@urmed.test','Demo Supplier Road, Hyderabad','36DEMO1234A1Z5','DEMO-DL-001','active')
       RETURNING id`,
      [vendorId, name],
    )).rows[0];
    suppliers.push(row.id);
  }

  // targetStatus requires a receipt+status-update step for partially_received/received;
  // the purchase_receipt_vendor_guard trigger only allows inserting a receipt while the
  // PO is still 'approved' or 'partially_received', so the PO starts 'approved' and is
  // promoted to its target status by UPDATE after the receipt exists (no update trigger).
  const poStatuses = [
    ["draft", "unpaid", 60],
    ["approved", "unpaid", 45],
    ["partially_received", "partially_paid", 30],
    ["received", "paid", 15],
    ["received", "paid", 7],
  ];
  let poSeq = 1;
  for (const [targetStatus, paymentStatus, ageDays] of poStatuses) {
    const supplierId = suppliers[poSeq % suppliers.length];
    const purchaseNumber = `DEMO-PO-${String(poSeq).padStart(3, "0")}`;
    const insertStatus = targetStatus === "draft" ? "draft" : "approved";
    const subtotal = 50000 + poSeq * 7000;
    const tax = Math.round(subtotal * 0.12);
    const total = subtotal + tax;
    const paid = paymentStatus === "paid" ? total : paymentStatus === "partially_paid" ? Math.round(total / 2) : 0;
    const createdAt = daysAgo(ageDays);
    const po = (await db.query(
      `INSERT INTO purchase_orders (
        purchase_number, vendor_id, supplier_id, invoice_number, invoice_date, supplier_gstin,
        place_of_supply_state_code, supply_type, subtotal_paise, cgst_paise, sgst_paise, tax_paise,
        total_paise, paid_paise, payment_status, status, created_by_profile_id, created_at
      ) VALUES ($1,$2,$3,$4,CURRENT_DATE - $5::integer, '36DEMO1234A1Z5','36','intrastate',$6,$7,$7,$8,$9,0,'unpaid',$10,$11,$12)
      RETURNING id`,
      [purchaseNumber, vendorId, supplierId, `INV-${purchaseNumber}`, ageDays, subtotal, Math.round(tax / 2), tax, total,
        insertStatus, vendorProfileId, createdAt.toISOString()],
    )).rows[0];
    const productIdx = poSeq % products.length;
    const receivedQty = targetStatus === "received" ? 300 : targetStatus === "partially_received" ? 150 : 0;
    await db.query(
      `INSERT INTO purchase_order_items (
        purchase_order_id, product_id, batch_number, expiry_date, quantity, purchase_price_paise,
        sale_price_paise, mrp_paise, gst_percent, taxable_paise, cgst_paise, sgst_paise, tax_paise,
        line_total_paise, received_quantity
      ) VALUES ($1,$2,$3,CURRENT_DATE + 540::integer,$4,$5,$6,$7,12,$8,$9,$9,$10,$11,$12)`,
      [po.id, products[productIdx].id, `DEMO-PO-BATCH-${poSeq}`, 300, 450, 500, 550, subtotal,
        Math.round(tax / 2), tax, total, receivedQty],
    );

    if (targetStatus === "partially_received" || targetStatus === "received") {
      await db.query(
        `INSERT INTO purchase_receipts (
          receipt_number, vendor_id, purchase_order_id, idempotency_key, supplier_gstin,
          place_of_supply_state_code, supply_type, subtotal_paise, cgst_paise, sgst_paise, tax_paise,
          total_paise, received_on, received_by_profile_id, created_at
        ) VALUES ($1,$2,$3,$4,'36DEMO1234A1Z5','36','intrastate',$5,$6,$6,$7,$8,CURRENT_DATE - $9::integer,$10,$11)`,
        [`DEMO-GRN-${String(poSeq).padStart(3, "0")}`, vendorId, po.id, `demo-grn-${poSeq}-idem`, subtotal,
          Math.round(tax / 2), tax, total, ageDays, vendorProfileId, createdAt.toISOString()],
      );
      await db.query(
        "UPDATE purchase_orders SET status = $1, paid_paise = $2, payment_status = $3 WHERE id = $4",
        [targetStatus, paid, paymentStatus, po.id],
      );
      if (paid > 0) {
        await db.query(
          `INSERT INTO supplier_payments (
            payment_number, vendor_id, supplier_id, purchase_order_id, idempotency_key, amount_paise,
            payment_mode, reference_number, payment_date, status, created_by_profile_id, created_at
          ) VALUES ($1,$2,$3,$4,$5,$6,'bank_transfer',$7,CURRENT_DATE - $8::integer,'completed',$9,$10)`,
          [`DEMO-PAY-${String(poSeq).padStart(3, "0")}`, vendorId, supplierId, po.id, `demo-pay-${poSeq}-idem`, paid,
            `REF-${purchaseNumber}`, ageDays, vendorProfileId, createdAt.toISOString()],
        );
      }
    }
    poSeq += 1;
  }

  // --- prescriptions: a few pending review ------------------------------------------
  await db.query(
    "DELETE FROM prescription_items WHERE prescription_id IN (SELECT id FROM prescriptions WHERE vendor_id = $1 AND prescription_number LIKE 'DEMO-%')",
    [vendorId],
  );
  await db.query("DELETE FROM prescriptions WHERE vendor_id = $1 AND prescription_number LIKE 'DEMO-%'", [vendorId]);
  await db.query(
    "DELETE FROM stored_documents WHERE vendor_id = $1 AND object_key LIKE 'demo/%'",
    [vendorId],
  );
  const customerProfile = (await db.query(
    "SELECT id FROM account_profiles WHERE auth_user_id = 'test:pglocal01:customer'",
  )).rows[0];
  const prescriptionDefs = [
    ["DEMO-RX-001", "pending_review", "Demo Patient One"],
    ["DEMO-RX-002", "pending_review", "Demo Patient Two"],
    ["DEMO-RX-003", "approved", "Demo Patient Three"],
    ["DEMO-RX-004", "clarification_requested", "Demo Patient Four"],
  ];
  for (const [number, status, patientName] of prescriptionDefs) {
    const document = (await db.query(
      `INSERT INTO stored_documents (
        owner_profile_id, vendor_id, purpose, object_key, original_filename, mime_type, size_bytes,
        sha256, malware_status, status
      ) VALUES ($1,$2,'prescription',$3,$4,'image/jpeg',102400,$5,'clean','active') RETURNING id`,
      [customerProfile.id, vendorId, `demo/${number}.jpg`, `${number}.jpg`, `0`.repeat(63) + number.slice(-1)],
    )).rows[0];
    const rx = (await db.query(
      `INSERT INTO prescriptions (
        prescription_number, customer_profile_id, vendor_id, document_id, patient_name, patient_address,
        prescriber_name, prescriber_address, prescribed_on, serial_number, status, created_at
      ) VALUES ($1,$2,$3,$4,$5,'Demo Patient Address, Hyderabad','Dr. Demo Prescriber','Demo Clinic, Hyderabad',
        CURRENT_DATE - 2, $6, $7, NOW())
      RETURNING id`,
      [number, customerProfile.id, vendorId, document.id, patientName, number, status],
    )).rows[0];
    await db.query(
      `INSERT INTO prescription_items (prescription_id, product_id, medicine_text, dosage_text, duration_text, quantity_approved)
       VALUES ($1,$2,$3,'1 tablet twice daily','5 days',10)`,
      [rx.id, products[0].id, products[0].name],
    );
  }

  await db.query("COMMIT");
  console.log(JSON.stringify({
    vendorId, products: products.length, inventoryBatches: inventoryRows.length,
    orders: orderSeq - 1, purchaseOrders: poStatuses.length, prescriptions: prescriptionDefs.length,
  }, null, 2));
} catch (error) {
  await db.query("ROLLBACK").catch(() => {});
  throw error;
} finally {
  await db.end();
}

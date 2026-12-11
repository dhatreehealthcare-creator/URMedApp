-- One-off demo data for the staging dhatree-vendor@dhatree.com pharmacy (vendor_id=2).
-- Idempotent: clears any existing DEMO-STG-* rows for this vendor before reinserting.

DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE vendor_id=2 AND order_number LIKE 'DEMO-STG-%');
DELETE FROM orders WHERE vendor_id=2 AND order_number LIKE 'DEMO-STG-%';
DELETE FROM supplier_payments WHERE vendor_id=2 AND payment_number LIKE 'DEMO-STG-%';
DELETE FROM purchase_receipt_items WHERE purchase_receipt_id IN (SELECT id FROM purchase_receipts WHERE vendor_id=2 AND receipt_number LIKE 'DEMO-STG-%');
DELETE FROM purchase_receipts WHERE vendor_id=2 AND receipt_number LIKE 'DEMO-STG-%';
DELETE FROM purchase_order_items WHERE purchase_order_id IN (SELECT id FROM purchase_orders WHERE vendor_id=2 AND purchase_number LIKE 'DEMO-STG-%');
DELETE FROM purchase_orders WHERE vendor_id=2 AND purchase_number LIKE 'DEMO-STG-%';
DELETE FROM suppliers WHERE vendor_id=2 AND business_name LIKE 'DEMO %';
DELETE FROM prescription_items WHERE prescription_id IN (SELECT id FROM prescriptions WHERE vendor_id=2 AND prescription_number LIKE 'DEMO-STG-%');
DELETE FROM prescriptions WHERE vendor_id=2 AND prescription_number LIKE 'DEMO-STG-%';
DELETE FROM stored_documents WHERE vendor_id=2 AND object_key LIKE 'demo-stg/%';
DELETE FROM pharmacy_inventory WHERE vendor_id=2 AND batch_number LIKE 'DEMO-STG-%';
DELETE FROM products WHERE source='demo_staging_fixture';

-- products ---------------------------------------------------------------------
INSERT INTO products (legacy_id, category_id, name, normalized_name, manufacturer, prescription_required, gst_percent, hsn_code, packaging, source, generic_name, trade_name, active, dosage_form_id, units_per_pack, governance_status, reference_mrp_paise, reference_sale_price_paise, pack_description, drug_schedule)
VALUES
 (2001, 1, 'DEMO Paracetamol 500mg', 'demo paracetamol 500mg', 'Demo Pharma Ltd', 0, 12, '30049099', 'Strip of 10', 'demo_staging_fixture', 'Paracetamol', 'DEMO Paracetamol', 1, 1, 10, 'approved', 2000, 1800, 'Strip of 10 tablets', 'OTC'),
 (2002, 1, 'DEMO Azithromycin 500mg', 'demo azithromycin 500mg', 'Demo Pharma Ltd', 1, 12, '30041020', 'Strip of 5', 'demo_staging_fixture', 'Azithromycin', 'DEMO Azithromycin', 1, 1, 5, 'approved', 9500, 8800, 'Strip of 5 tablets', 'H'),
 (2003, 1, 'DEMO Vitamin C 500mg', 'demo vitamin c 500mg', 'Demo Pharma Ltd', 0, 5, '21069099', 'Strip of 15', 'demo_staging_fixture', 'Ascorbic Acid', 'DEMO Vitamin C', 1, 1, 15, 'approved', 1200, 1100, 'Strip of 15 tablets', 'OTC'),
 (2004, 1, 'DEMO Cetirizine 10mg', 'demo cetirizine 10mg', 'Demo Pharma Ltd', 0, 12, '30049099', 'Strip of 10', 'demo_staging_fixture', 'Cetirizine', 'DEMO Cetirizine', 1, 1, 10, 'approved', 800, 700, 'Strip of 10 tablets', 'OTC'),
 (2005, 1, 'DEMO Amoxicillin 500mg', 'demo amoxicillin 500mg', 'Demo Pharma Ltd', 1, 12, '30041020', 'Strip of 10', 'demo_staging_fixture', 'Amoxicillin', 'DEMO Amoxicillin', 1, 2, 10, 'approved', 6500, 6000, 'Strip of 10 capsules', 'H'),
 (2006, 1, 'DEMO Cough Syrup 100ml', 'demo cough syrup 100ml', 'Demo Pharma Ltd', 0, 12, '30049099', '100ml bottle', 'demo_staging_fixture', 'Dextromethorphan', 'DEMO Cough Syrup', 1, 1, 1, 'approved', 1500, 1350, '100ml bottle', 'OTC'),
 (2007, 1, 'DEMO Insulin Glargine Injection', 'demo insulin glargine injection', 'Demo Pharma Ltd', 1, 5, '30043190', 'Vial of 1', 'demo_staging_fixture', 'Insulin Glargine', 'DEMO Insulin Glargine', 1, 3, 1, 'approved', 13000, 12000, 'Vial of 1', 'H');

-- inventory batches --------------------------------------------------------------
INSERT INTO pharmacy_inventory (vendor_id, product_id, batch_number, expiry_date, manufacturing_date, purchase_price_paise, sale_price_paise, mrp_paise, quantity, gst_percent, reorder_level, quarantine_status, active)
VALUES
 (2, (SELECT id FROM products WHERE legacy_id=2001), 'DEMO-STG-001', date('now','+400 days'), date('now','-60 days'), 1400, 1800, 2000, 120, 12, 20, 'available', 1),
 (2, (SELECT id FROM products WHERE legacy_id=2002), 'DEMO-STG-002', date('now','+400 days'), date('now','-60 days'), 7000, 8800, 9500, 80, 12, 15, 'available', 1),
 (2, (SELECT id FROM products WHERE legacy_id=2003), 'DEMO-STG-003', date('now','+400 days'), date('now','-60 days'), 850, 1100, 1200, 150, 5, 30, 'available', 1),
 (2, (SELECT id FROM products WHERE legacy_id=2004), 'DEMO-STG-004', date('now','+400 days'), date('now','-60 days'), 500, 700, 800, 8, 12, 20, 'available', 1),
 (2, (SELECT id FROM products WHERE legacy_id=2005), 'DEMO-STG-005', date('now','+18 days'), date('now','-60 days'), 4600, 6000, 6500, 60, 12, 15, 'available', 1),
 (2, (SELECT id FROM products WHERE legacy_id=2006), 'DEMO-STG-006', date('now','+400 days'), date('now','-60 days'), 1000, 1350, 1500, 90, 12, 20, 'available', 1),
 (2, (SELECT id FROM products WHERE legacy_id=2007), 'DEMO-STG-007', date('now','-5 days'), date('now','-200 days'), 9500, 12000, 13000, 40, 5, 10, 'available', 1);

-- orders: 15 orders over the last 15 days, 1 line item each ----------------------
INSERT INTO orders (order_number, customer_profile_id, vendor_id, order_type, subtotal_paise, tax_paise, delivery_fee_paise, total_paise, payment_method, payment_status, delivery_method, order_status, delivery_status, customer_name, customer_phone, delivery_address, inventory_status, prescription_status, created_at, updated_at, delivered_at)
VALUES
 ('DEMO-STG-ORD-001', 6, 2, 'online', 1*1800, round(1*1800*0.12), 3000, 1*1800+round(1*1800*0.12)+3000, 'upi', 'paid', 'urmed', 'delivered', 'delivered', 'Demo Customer 1', '9000090001', 'Demo Address, Hyderabad', 'committed', 'not_required', datetime('now','-14 days'), datetime('now','-14 days'), datetime('now','-13 days')),
 ('DEMO-STG-ORD-002', 6, 2, 'online', 2*8800, round(2*8800*0.12), 3000, 2*8800+round(2*8800*0.12)+3000, 'upi', 'paid', 'urmed', 'out_for_delivery', 'out_for_delivery', 'Demo Customer 2', '9000090002', 'Demo Address, Hyderabad', 'committed', 'not_required', datetime('now','-13 days'), datetime('now','-13 days'), NULL),
 ('DEMO-STG-ORD-003', 6, 2, 'online', 3*1100, round(3*1100*0.05), 0, 3*1100+round(3*1100*0.05), 'cod', 'pending', 'pickup', 'confirmed', 'awaiting_confirmation', 'Demo Customer 3', '9000090003', 'Demo Address, Hyderabad', 'committed', 'not_required', datetime('now','-12 days'), datetime('now','-12 days'), NULL),
 ('DEMO-STG-ORD-004', 6, 2, 'online', 1*6000, round(1*6000*0.12), 3000, 1*6000+round(1*6000*0.12)+3000, 'upi', 'refunded', 'urmed', 'cancelled', 'cancelled', 'Demo Customer 4', '9000090004', 'Demo Address, Hyderabad', 'released', 'not_required', datetime('now','-11 days'), datetime('now','-11 days'), NULL),
 ('DEMO-STG-ORD-005', 6, 2, 'online', 2*1350, round(2*1350*0.12), 3000, 2*1350+round(2*1350*0.12)+3000, 'cod', 'pending', 'urmed', 'placed', 'awaiting_confirmation', 'Demo Customer 5', '9000090005', 'Demo Address, Hyderabad', 'committed', 'not_required', datetime('now','-10 days'), datetime('now','-10 days'), NULL),
 ('DEMO-STG-ORD-006', 6, 2, 'online', 2*1800, round(2*1800*0.12), 3000, 2*1800+round(2*1800*0.12)+3000, 'upi', 'paid', 'urmed', 'delivered', 'delivered', 'Demo Customer 6', '9000090006', 'Demo Address, Hyderabad', 'committed', 'not_required', datetime('now','-9 days'), datetime('now','-9 days'), datetime('now','-8 days')),
 ('DEMO-STG-ORD-007', 6, 2, 'online', 3*8800, round(3*8800*0.12), 3000, 3*8800+round(3*8800*0.12)+3000, 'upi', 'paid', 'urmed', 'out_for_delivery', 'out_for_delivery', 'Demo Customer 1', '9000090001', 'Demo Address, Hyderabad', 'committed', 'not_required', datetime('now','-8 days'), datetime('now','-8 days'), NULL),
 ('DEMO-STG-ORD-008', 6, 2, 'online', 1*1100, round(1*1100*0.05), 0, 1*1100+round(1*1100*0.05), 'cod', 'pending', 'pickup', 'confirmed', 'awaiting_confirmation', 'Demo Customer 2', '9000090002', 'Demo Address, Hyderabad', 'committed', 'not_required', datetime('now','-7 days'), datetime('now','-7 days'), NULL),
 ('DEMO-STG-ORD-009', 6, 2, 'online', 2*6000, round(2*6000*0.12), 3000, 2*6000+round(2*6000*0.12)+3000, 'upi', 'refunded', 'urmed', 'cancelled', 'cancelled', 'Demo Customer 3', '9000090003', 'Demo Address, Hyderabad', 'released', 'not_required', datetime('now','-6 days'), datetime('now','-6 days'), NULL),
 ('DEMO-STG-ORD-010', 6, 2, 'online', 3*1350, round(3*1350*0.12), 3000, 3*1350+round(3*1350*0.12)+3000, 'cod', 'pending', 'urmed', 'placed', 'awaiting_confirmation', 'Demo Customer 4', '9000090004', 'Demo Address, Hyderabad', 'committed', 'not_required', datetime('now','-5 days'), datetime('now','-5 days'), NULL),
 ('DEMO-STG-ORD-011', 6, 2, 'online', 1*1800, round(1*1800*0.12), 3000, 1*1800+round(1*1800*0.12)+3000, 'upi', 'paid', 'urmed', 'delivered', 'delivered', 'Demo Customer 5', '9000090005', 'Demo Address, Hyderabad', 'committed', 'not_required', datetime('now','-4 days'), datetime('now','-4 days'), datetime('now','-3 days')),
 ('DEMO-STG-ORD-012', 6, 2, 'online', 2*8800, round(2*8800*0.12), 3000, 2*8800+round(2*8800*0.12)+3000, 'upi', 'paid', 'urmed', 'out_for_delivery', 'out_for_delivery', 'Demo Customer 6', '9000090006', 'Demo Address, Hyderabad', 'committed', 'not_required', datetime('now','-3 days'), datetime('now','-3 days'), NULL),
 ('DEMO-STG-ORD-013', 6, 2, 'online', 3*1100, round(3*1100*0.05), 0, 3*1100+round(3*1100*0.05), 'cod', 'pending', 'pickup', 'confirmed', 'awaiting_confirmation', 'Demo Customer 1', '9000090001', 'Demo Address, Hyderabad', 'committed', 'not_required', datetime('now','-2 days'), datetime('now','-2 days'), NULL),
 ('DEMO-STG-ORD-014', 6, 2, 'online', 1*6000, round(1*6000*0.12), 3000, 1*6000+round(1*6000*0.12)+3000, 'upi', 'paid', 'urmed', 'placed', 'awaiting_confirmation', 'Demo Customer 2', '9000090002', 'Demo Address, Hyderabad', 'committed', 'not_required', datetime('now','-1 days'), datetime('now','-1 days'), NULL),
 ('DEMO-STG-ORD-015', 6, 2, 'online', 2*1350, round(2*1350*0.12), 3000, 2*1350+round(2*1350*0.12)+3000, 'upi', 'paid', 'urmed', 'confirmed', 'awaiting_confirmation', 'Demo Customer 3', '9000090003', 'Demo Address, Hyderabad', 'committed', 'not_required', datetime('now'), datetime('now'), NULL);

INSERT INTO order_items (order_id, inventory_id, product_id, product_name, batch_number, quantity, unit_price_paise, gst_percent, hsn_code, taxable_paise, cgst_paise, sgst_paise, line_total_paise, unit_cost_paise, cost_paise)
VALUES
 ((SELECT id FROM orders WHERE order_number='DEMO-STG-ORD-001'), (SELECT id FROM pharmacy_inventory WHERE batch_number='DEMO-STG-001'), (SELECT id FROM products WHERE legacy_id=2001), 'DEMO Paracetamol 500mg', 'DEMO-STG-001', 1, 1800, 12, '30049099', 1800, round(1800*0.06), round(1800*0.06), 1800+round(1800*0.06)*2, 1400, 1400),
 ((SELECT id FROM orders WHERE order_number='DEMO-STG-ORD-002'), (SELECT id FROM pharmacy_inventory WHERE batch_number='DEMO-STG-002'), (SELECT id FROM products WHERE legacy_id=2002), 'DEMO Azithromycin 500mg', 'DEMO-STG-002', 2, 8800, 12, '30041020', 2*8800, round(2*8800*0.06), round(2*8800*0.06), 2*8800+round(2*8800*0.06)*2, 7000, 2*7000),
 ((SELECT id FROM orders WHERE order_number='DEMO-STG-ORD-003'), (SELECT id FROM pharmacy_inventory WHERE batch_number='DEMO-STG-003'), (SELECT id FROM products WHERE legacy_id=2003), 'DEMO Vitamin C 500mg', 'DEMO-STG-003', 3, 1100, 5, '21069099', 3*1100, round(3*1100*0.025), round(3*1100*0.025), 3*1100+round(3*1100*0.025)*2, 850, 3*850),
 ((SELECT id FROM orders WHERE order_number='DEMO-STG-ORD-004'), (SELECT id FROM pharmacy_inventory WHERE batch_number='DEMO-STG-005'), (SELECT id FROM products WHERE legacy_id=2005), 'DEMO Amoxicillin 500mg', 'DEMO-STG-005', 1, 6000, 12, '30041020', 6000, round(6000*0.06), round(6000*0.06), 6000+round(6000*0.06)*2, 4600, 4600),
 ((SELECT id FROM orders WHERE order_number='DEMO-STG-ORD-005'), (SELECT id FROM pharmacy_inventory WHERE batch_number='DEMO-STG-006'), (SELECT id FROM products WHERE legacy_id=2006), 'DEMO Cough Syrup 100ml', 'DEMO-STG-006', 2, 1350, 12, '30049099', 2*1350, round(2*1350*0.06), round(2*1350*0.06), 2*1350+round(2*1350*0.06)*2, 1000, 2*1000),
 ((SELECT id FROM orders WHERE order_number='DEMO-STG-ORD-006'), (SELECT id FROM pharmacy_inventory WHERE batch_number='DEMO-STG-001'), (SELECT id FROM products WHERE legacy_id=2001), 'DEMO Paracetamol 500mg', 'DEMO-STG-001', 2, 1800, 12, '30049099', 2*1800, round(2*1800*0.06), round(2*1800*0.06), 2*1800+round(2*1800*0.06)*2, 1400, 2*1400),
 ((SELECT id FROM orders WHERE order_number='DEMO-STG-ORD-007'), (SELECT id FROM pharmacy_inventory WHERE batch_number='DEMO-STG-002'), (SELECT id FROM products WHERE legacy_id=2002), 'DEMO Azithromycin 500mg', 'DEMO-STG-002', 3, 8800, 12, '30041020', 3*8800, round(3*8800*0.06), round(3*8800*0.06), 3*8800+round(3*8800*0.06)*2, 7000, 3*7000),
 ((SELECT id FROM orders WHERE order_number='DEMO-STG-ORD-008'), (SELECT id FROM pharmacy_inventory WHERE batch_number='DEMO-STG-003'), (SELECT id FROM products WHERE legacy_id=2003), 'DEMO Vitamin C 500mg', 'DEMO-STG-003', 1, 1100, 5, '21069099', 1100, round(1100*0.025), round(1100*0.025), 1100+round(1100*0.025)*2, 850, 850),
 ((SELECT id FROM orders WHERE order_number='DEMO-STG-ORD-009'), (SELECT id FROM pharmacy_inventory WHERE batch_number='DEMO-STG-005'), (SELECT id FROM products WHERE legacy_id=2005), 'DEMO Amoxicillin 500mg', 'DEMO-STG-005', 2, 6000, 12, '30041020', 2*6000, round(2*6000*0.06), round(2*6000*0.06), 2*6000+round(2*6000*0.06)*2, 4600, 2*4600),
 ((SELECT id FROM orders WHERE order_number='DEMO-STG-ORD-010'), (SELECT id FROM pharmacy_inventory WHERE batch_number='DEMO-STG-006'), (SELECT id FROM products WHERE legacy_id=2006), 'DEMO Cough Syrup 100ml', 'DEMO-STG-006', 3, 1350, 12, '30049099', 3*1350, round(3*1350*0.06), round(3*1350*0.06), 3*1350+round(3*1350*0.06)*2, 1000, 3*1000),
 ((SELECT id FROM orders WHERE order_number='DEMO-STG-ORD-011'), (SELECT id FROM pharmacy_inventory WHERE batch_number='DEMO-STG-001'), (SELECT id FROM products WHERE legacy_id=2001), 'DEMO Paracetamol 500mg', 'DEMO-STG-001', 1, 1800, 12, '30049099', 1800, round(1800*0.06), round(1800*0.06), 1800+round(1800*0.06)*2, 1400, 1400),
 ((SELECT id FROM orders WHERE order_number='DEMO-STG-ORD-012'), (SELECT id FROM pharmacy_inventory WHERE batch_number='DEMO-STG-002'), (SELECT id FROM products WHERE legacy_id=2002), 'DEMO Azithromycin 500mg', 'DEMO-STG-002', 2, 8800, 12, '30041020', 2*8800, round(2*8800*0.06), round(2*8800*0.06), 2*8800+round(2*8800*0.06)*2, 7000, 2*7000),
 ((SELECT id FROM orders WHERE order_number='DEMO-STG-ORD-013'), (SELECT id FROM pharmacy_inventory WHERE batch_number='DEMO-STG-003'), (SELECT id FROM products WHERE legacy_id=2003), 'DEMO Vitamin C 500mg', 'DEMO-STG-003', 3, 1100, 5, '21069099', 3*1100, round(3*1100*0.025), round(3*1100*0.025), 3*1100+round(3*1100*0.025)*2, 850, 3*850),
 ((SELECT id FROM orders WHERE order_number='DEMO-STG-ORD-014'), (SELECT id FROM pharmacy_inventory WHERE batch_number='DEMO-STG-005'), (SELECT id FROM products WHERE legacy_id=2005), 'DEMO Amoxicillin 500mg', 'DEMO-STG-005', 1, 6000, 12, '30041020', 6000, round(6000*0.06), round(6000*0.06), 6000+round(6000*0.06)*2, 4600, 4600),
 ((SELECT id FROM orders WHERE order_number='DEMO-STG-ORD-015'), (SELECT id FROM pharmacy_inventory WHERE batch_number='DEMO-STG-006'), (SELECT id FROM products WHERE legacy_id=2006), 'DEMO Cough Syrup 100ml', 'DEMO-STG-006', 2, 1350, 12, '30049099', 2*1350, round(2*1350*0.06), round(2*1350*0.06), 2*1350+round(2*1350*0.06)*2, 1000, 2*1000);

-- suppliers & purchases ------------------------------------------------------------
INSERT INTO suppliers (vendor_id, business_name, contact_name, phone, email, address, gst_number, drug_licence_number, status)
VALUES (2, 'DEMO MedSupply Distributors', 'Demo Contact', '9000009999', 'demo-supplier@urmed.test', 'Demo Supplier Road, Hyderabad', '36DEMO1234A1Z5', 'DEMO-DL-001', 'active');

INSERT INTO purchase_orders (purchase_number, vendor_id, supplier_id, invoice_number, invoice_date, supplier_gstin, place_of_supply_state_code, supply_type, subtotal_paise, cgst_paise, sgst_paise, tax_paise, total_paise, paid_paise, payment_status, status, intake_stage, created_by_profile_id, created_at)
VALUES ('DEMO-STG-PO-001', 2, (SELECT id FROM suppliers WHERE business_name='DEMO MedSupply Distributors'), 'INV-DEMO-STG-PO-001', date('now','-20 days'), '36DEMO1234A1Z5', '36', 'intrastate', 150000, 9000, 9000, 18000, 168000, 0, 'unpaid', 'draft', 'draft', 3, datetime('now','-20 days'));

INSERT INTO purchase_order_items (purchase_order_id, product_id, batch_number, expiry_date, quantity, purchase_price_paise, sale_price_paise, mrp_paise, gst_percent, taxable_paise, cgst_paise, sgst_paise, tax_paise, line_total_paise, received_quantity)
VALUES ((SELECT id FROM purchase_orders WHERE purchase_number='DEMO-STG-PO-001'), (SELECT id FROM products WHERE legacy_id=2003), 'DEMO-STG-PO-BATCH-1', date('now','+540 days'), 300, 850, 1100, 1200, 5, 150000, 9000, 9000, 18000, 168000, 0);

INSERT INTO pharmacy_inventory (vendor_id, product_id, batch_number, expiry_date, manufacturing_date, purchase_price_paise, sale_price_paise, mrp_paise, quantity, gst_percent, reorder_level, quarantine_status, active)
VALUES (2, (SELECT id FROM products WHERE legacy_id=2001), 'DEMO-STG-PO-BATCH-2', date('now','+400 days'), date('now','-5 days'), 1400, 1800, 2000, 300, 12, 20, 'available', 1);

INSERT INTO purchase_orders (purchase_number, vendor_id, supplier_id, invoice_number, invoice_date, supplier_gstin, place_of_supply_state_code, supply_type, subtotal_paise, cgst_paise, sgst_paise, tax_paise, total_paise, paid_paise, payment_status, status, intake_stage, created_by_profile_id, created_at)
VALUES ('DEMO-STG-PO-002', 2, (SELECT id FROM suppliers WHERE business_name='DEMO MedSupply Distributors'), 'INV-DEMO-STG-PO-002', date('now','-15 days'), '36DEMO1234A1Z5', '36', 'intrastate', 420000, 25200, 25200, 50400, 470400, 470400, 'paid', 'approved', 'approved', 3, datetime('now','-15 days'));

INSERT INTO purchase_order_items (purchase_order_id, product_id, inventory_id, batch_number, expiry_date, quantity, purchase_price_paise, sale_price_paise, mrp_paise, gst_percent, taxable_paise, cgst_paise, sgst_paise, tax_paise, line_total_paise, received_quantity)
VALUES ((SELECT id FROM purchase_orders WHERE purchase_number='DEMO-STG-PO-002'), (SELECT id FROM products WHERE legacy_id=2001), (SELECT id FROM pharmacy_inventory WHERE batch_number='DEMO-STG-PO-BATCH-2'), 'DEMO-STG-PO-BATCH-2', date('now','+400 days'), 300, 1400, 1800, 2000, 12, 420000, 25200, 25200, 50400, 470400, 300);

INSERT INTO purchase_receipts (receipt_number, vendor_id, purchase_order_id, idempotency_key, supplier_gstin, place_of_supply_state_code, supply_type, subtotal_paise, cgst_paise, sgst_paise, tax_paise, total_paise, received_on, received_by_profile_id, created_at)
VALUES ('DEMO-STG-GRN-001', 2, (SELECT id FROM purchase_orders WHERE purchase_number='DEMO-STG-PO-002'), 'demo-stg-grn-1-idem', '36DEMO1234A1Z5', '36', 'intrastate', 420000, 25200, 25200, 50400, 470400, date('now','-14 days'), 3, datetime('now','-14 days'));

INSERT INTO purchase_receipt_items (purchase_receipt_id, purchase_order_item_id, inventory_id, quantity, purchase_price_paise, gst_percent, taxable_paise, tax_paise, line_total_paise, cgst_paise, sgst_paise)
VALUES ((SELECT id FROM purchase_receipts WHERE receipt_number='DEMO-STG-GRN-001'), (SELECT id FROM purchase_order_items WHERE purchase_order_id=(SELECT id FROM purchase_orders WHERE purchase_number='DEMO-STG-PO-002')), (SELECT id FROM pharmacy_inventory WHERE batch_number='DEMO-STG-PO-BATCH-2'), 300, 1400, 12, 420000, 50400, 470400, 25200, 25200);

UPDATE purchase_orders SET status='received', intake_stage='received' WHERE purchase_number='DEMO-STG-PO-002';

INSERT INTO supplier_payments (payment_number, vendor_id, supplier_id, purchase_order_id, idempotency_key, amount_paise, payment_mode, reference_number, payment_date, status, created_by_profile_id, created_at)
VALUES ('DEMO-STG-PAY-001', 2, (SELECT id FROM suppliers WHERE business_name='DEMO MedSupply Distributors'), (SELECT id FROM purchase_orders WHERE purchase_number='DEMO-STG-PO-002'), 'demo-stg-pay-1-idem', 470400, 'bank_transfer', 'REF-DEMO-STG-PO-002', date('now','-13 days'), 'completed', 3, datetime('now','-13 days'));

-- prescriptions ---------------------------------------------------------------------
INSERT INTO stored_documents (owner_profile_id, vendor_id, purpose, object_key, original_filename, mime_type, size_bytes, sha256, malware_status, status)
VALUES
 (6, 2, 'prescription', 'demo-stg/DEMO-STG-RX-001.jpg', 'DEMO-STG-RX-001.jpg', 'image/jpeg', 102400, '0000000000000000000000000000000000000000000000000000000000001', 'clean', 'active'),
 (6, 2, 'prescription', 'demo-stg/DEMO-STG-RX-002.jpg', 'DEMO-STG-RX-002.jpg', 'image/jpeg', 102400, '0000000000000000000000000000000000000000000000000000000000002', 'clean', 'active'),
 (6, 2, 'prescription', 'demo-stg/DEMO-STG-RX-003.jpg', 'DEMO-STG-RX-003.jpg', 'image/jpeg', 102400, '0000000000000000000000000000000000000000000000000000000000003', 'clean', 'active');

INSERT INTO prescriptions (prescription_number, customer_profile_id, vendor_id, document_id, patient_name, patient_address, prescriber_name, prescriber_address, prescribed_on, serial_number, status, created_at)
VALUES
 ('DEMO-STG-RX-001', 6, 2, (SELECT id FROM stored_documents WHERE object_key='demo-stg/DEMO-STG-RX-001.jpg'), 'Demo Patient One', 'Demo Patient Address, Hyderabad', 'Dr. Demo Prescriber', 'Demo Clinic, Hyderabad', date('now','-2 days'), 'DEMO-STG-RX-001', 'uploaded', datetime('now','-2 days')),
 ('DEMO-STG-RX-002', 6, 2, (SELECT id FROM stored_documents WHERE object_key='demo-stg/DEMO-STG-RX-002.jpg'), 'Demo Patient Two', 'Demo Patient Address, Hyderabad', 'Dr. Demo Prescriber', 'Demo Clinic, Hyderabad', date('now','-1 days'), 'DEMO-STG-RX-002', 'uploaded', datetime('now','-1 days')),
 ('DEMO-STG-RX-003', 6, 2, (SELECT id FROM stored_documents WHERE object_key='demo-stg/DEMO-STG-RX-003.jpg'), 'Demo Patient Three', 'Demo Patient Address, Hyderabad', 'Dr. Demo Prescriber', 'Demo Clinic, Hyderabad', date('now','-3 days'), 'DEMO-STG-RX-003', 'approved', datetime('now','-3 days'));

INSERT INTO prescription_items (prescription_id, product_id, medicine_text, dosage_text, duration_text, quantity_approved)
VALUES
 ((SELECT id FROM prescriptions WHERE prescription_number='DEMO-STG-RX-001'), (SELECT id FROM products WHERE legacy_id=2002), 'DEMO Azithromycin 500mg', '1 tablet once daily', '5 days', 5),
 ((SELECT id FROM prescriptions WHERE prescription_number='DEMO-STG-RX-002'), (SELECT id FROM products WHERE legacy_id=2005), 'DEMO Amoxicillin 500mg', '1 capsule twice daily', '7 days', 14),
 ((SELECT id FROM prescriptions WHERE prescription_number='DEMO-STG-RX-003'), (SELECT id FROM products WHERE legacy_id=2001), 'DEMO Paracetamol 500mg', '1 tablet thrice daily', '3 days', 9);

-- Stage 2C.2F Phase 0 Technical Remediation:
-- 1) Update v_cod_rider_custody_summary so opening-balance amounts in account 1120
--    are exposed and reconciled cleanly without requiring GL-mode cod_collections.
-- 2) Tighten supplier_payments_insert_guard to cap supplier payments against actual
--    received goods liabilities (purchase_receipts) rather than unreceived PO totals.

DROP VIEW IF EXISTS `v_cod_rider_custody_summary`;
--> statement-breakpoint
CREATE VIEW `v_cod_rider_custody_summary` AS
SELECT
  da.`id` AS `agent_id`,
  ap.`name` AS `agent_name`,
  COALESCE(SUM(CASE WHEN c.`delivery_method` = 'urmed' THEN c.`collected_amount_paise` ELSE 0 END), 0) AS `total_collected_paise`,
  COALESCE(SUM(CASE WHEN c.`status` = 'collected_by_rider' THEN c.`collected_amount_paise` - c.`remitted_paise` - c.`shortage_resolved_paise` ELSE 0 END), 0) AS `unremitted_cash_paise`,
  COALESCE(SUM(CASE WHEN c.`status` = 'remitted_pending_verification' THEN c.`remitted_paise` - c.`verified_paise` ELSE 0 END), 0) AS `pending_verification_paise`,
  COALESCE((
    SELECT COALESCE(SUM(d.`amount_paise` - d.`resolved_paise`), 0)
    FROM `cod_discrepancies` d
    WHERE d.`agent_id` = da.`id` AND d.`discrepancy_type` = 'shortage'
  ), 0) AS `open_shortage_paise`,
  COALESCE((
    SELECT COALESCE(SUM(jel.`debit_paise` - jel.`credit_paise`), 0)
    FROM `journal_entry_lines` jel
    JOIN `journal_entries` je ON je.`id` = jel.`journal_entry_id`
    JOIN `chart_of_accounts` coa ON coa.`id` = jel.`account_id`
    WHERE coa.`code` = '1120'
      AND je.`entity_scope` = 'platform'
      AND je.`entry_type` = 'opening_balance'
      AND je.`status` IN ('posted', 'reversed')
      AND jel.`party_type` = 'rider'
      AND jel.`party_id` = da.`id`
  ), 0) AS `opening_balance_1120_paise`,
  COALESCE((
    SELECT COALESCE(SUM(jel.`debit_paise` - jel.`credit_paise`), 0)
    FROM `journal_entry_lines` jel
    JOIN `journal_entries` je ON je.`id` = jel.`journal_entry_id`
    JOIN `chart_of_accounts` coa ON coa.`id` = jel.`account_id`
    WHERE coa.`code` = '1120'
      AND je.`entity_scope` = 'platform'
      AND je.`status` IN ('posted', 'reversed')
      AND jel.`party_type` = 'rider'
      AND jel.`party_id` = da.`id`
  ), 0) AS `gl_1120_custody_balance_paise`,
  COALESCE((
    SELECT COALESCE(SUM(lc.`collected_amount_paise`), 0)
    FROM `cod_collections` lc
    WHERE lc.`agent_id` = da.`id`
      AND lc.`accounting_mode` = 'legacy'
      AND lc.`delivery_method` = 'urmed'
      AND lc.`status` IN ('verified_settled', 'settled_with_shortage')
      AND EXISTS (
        SELECT 1
        FROM `cod_remittance_allocations` a
        JOIN `cod_remittances` r ON r.`id` = a.`remittance_id`
        WHERE a.`collection_id` = lc.`id`
          AND a.`status` = 'verified'
          AND r.`verification_journal_entry_id` IS NOT NULL
      )
  ), 0) AS `settled_legacy_collection_paise`,
  MIN(CASE WHEN c.`status` = 'collected_by_rider' THEN c.`collected_at` ELSE NULL END) AS `oldest_unremitted_collected_at`
FROM `delivery_agents` da
JOIN `account_profiles` ap ON ap.`id` = da.`profile_id`
LEFT JOIN `cod_collections` c ON c.`agent_id` = da.`id` AND c.`accounting_mode` = 'gl'
GROUP BY da.`id`, ap.`name`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `supplier_payments_insert_guard`;
--> statement-breakpoint
CREATE TRIGGER `supplier_payments_insert_guard`
BEFORE INSERT ON `supplier_payments`
WHEN NEW.`amount_paise` <= 0
  OR NEW.`status` <> 'completed'
  OR length(trim(NEW.`idempotency_key`)) < 8
  OR NEW.`payment_date` NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
  OR NOT EXISTS (
    SELECT 1 FROM `purchase_orders` po
    WHERE po.`id` = NEW.`purchase_order_id`
      AND po.`vendor_id` = NEW.`vendor_id`
      AND po.`supplier_id` = NEW.`supplier_id`
      AND po.`status` IN ('partially_received', 'received', 'posted')
      AND NEW.`amount_paise` <= MIN(
        po.`total_paise`,
        CASE
          WHEN EXISTS (
            SELECT 1 FROM `purchase_receipts` pr
            WHERE pr.`purchase_order_id` = po.`id` AND pr.`vendor_id` = NEW.`vendor_id`
          ) THEN COALESCE((
            SELECT SUM(CASE
              WHEN pr.`total_paise` > 0 THEN pr.`total_paise`
              ELSE COALESCE((
                SELECT SUM(pri.`line_total_paise`)
                FROM `purchase_receipt_items` pri
                WHERE pri.`purchase_receipt_id` = pr.`id`
              ), 0)
            END)
            FROM `purchase_receipts` pr
            WHERE pr.`purchase_order_id` = po.`id` AND pr.`vendor_id` = NEW.`vendor_id`
          ), 0)
          WHEN po.`status` IN ('received', 'posted') THEN po.`total_paise`
          ELSE 0
        END
      )
        - COALESCE((
          SELECT SUM(sr.`total_paise`)
          FROM `supplier_returns` sr
          WHERE sr.`purchase_order_id` = po.`id`
            AND sr.`vendor_id` = NEW.`vendor_id`
            AND sr.`status` = 'completed'
        ), 0)
        - COALESCE((
          SELECT SUM(sp.`amount_paise`)
          FROM `supplier_payments` sp
          WHERE sp.`purchase_order_id` = po.`id`
            AND sp.`vendor_id` = NEW.`vendor_id`
            AND sp.`status` = 'completed'
        ), 0)
  )
BEGIN
  SELECT RAISE(ABORT, 'supplier_payment_invalid');
END;

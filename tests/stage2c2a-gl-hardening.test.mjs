import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  createAccountingPeriod,
  transitionAccountingPeriodStatus,
} from "../lib/accounting-periods.ts";
import { requireAdminProfile } from "../lib/admin-access.ts";
import { getChartOfAccountByCode } from "../lib/chart-of-accounts.ts";
import {
  listAccountingAuditLog,
  postBalancedJournalEntry,
  reverseJournalEntry,
} from "../lib/gl-posting.ts";
import { GlDomainError } from "../lib/gl-shared.ts";

class SqliteStatementMock {
  constructor(sqlite, sql) {
    this.sqlite = sqlite;
    this.sql = sql;
    this.values = [];
  }

  bind(...values) {
    this.values = values;
    return this;
  }

  async first() {
    return this.sqlite.prepare(this.sql).get(...this.values) ?? null;
  }

  async all() {
    return { results: this.sqlite.prepare(this.sql).all(...this.values) };
  }

  async run() {
    const result = this.sqlite.prepare(this.sql).run(...this.values);
    return {
      success: true,
      meta: {
        changes: Number(result.changes),
        last_row_id: Number(result.lastInsertRowid),
      },
    };
  }
}

class SqliteD1Mock {
  constructor(sqlite) {
    this.sqlite = sqlite;
  }

  prepare(sql) {
    return new SqliteStatementMock(this.sqlite, sql);
  }

  async batch(statements) {
    this.sqlite.exec("BEGIN IMMEDIATE");
    try {
      const results = [];
      for (const stmt of statements) {
        results.push(await stmt.run());
      }
      this.sqlite.exec("COMMIT");
      return results;
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      throw error;
    }
  }
}

function migrationStatements(relativePath) {
  return readFileSync(new URL(relativePath, import.meta.url), "utf8")
    .split("--> statement-breakpoint")
    .map((s) => s.trim())
    .filter(Boolean);
}

function setupHardenedGlDb(t) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE account_profiles (
      id INTEGER PRIMARY KEY,
      auth_user_id TEXT,
      name TEXT NOT NULL,
      email TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL DEFAULT 'vendor',
      status TEXT NOT NULL DEFAULT 'active'
    );
    CREATE TABLE vendors (
      id INTEGER PRIMARY KEY,
      profile_id INTEGER REFERENCES account_profiles(id),
      business_name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active'
    );
    CREATE TABLE vendor_staff (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      vendor_id INTEGER NOT NULL REFERENCES vendors(id),
      profile_id INTEGER NOT NULL REFERENCES account_profiles(id),
      staff_role TEXT NOT NULL,
      permissions_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'active'
    );
    CREATE TABLE entity_sequences (
      entity_name TEXT PRIMARY KEY NOT NULL,
      last_value INTEGER NOT NULL DEFAULT 0
    );
    INSERT INTO account_profiles (id, auth_user_id, name, email, role, status) VALUES
      (1, 'auth:admin', 'Company Owner Admin', 'admin@urmed.test', 'admin', 'active'),
      (2, 'auth:vendor-owner', 'Pharmacy Owner', 'owner@urmed.test', 'vendor', 'active'),
      (3, 'auth:vendor-admin', 'Pharmacy Store Admin Staff', 'storeadmin@urmed.test', 'vendor', 'active'),
      (4, 'auth:customer', 'Customer User', 'cust@urmed.test', 'customer', 'active'),
      (5, 'auth:admin-inactive', 'Suspended Admin', 'oldadmin@urmed.test', 'admin', 'inactive');
    INSERT INTO vendors (id, profile_id, business_name) VALUES
      (10, 2, 'MedFirst Pharmacy');
    INSERT INTO vendor_staff (vendor_id, profile_id, staff_role, permissions_json, status) VALUES
      (10, 3, 'pharmacist', '["accounts.periods.manage","accounts.read"]', 'active');
  `);

  for (const stmt of migrationStatements("../drizzle/0051_stage2c_gl_foundation.sql")) {
    sqlite.exec(stmt);
  }
  for (const stmt of migrationStatements("../drizzle/0052_stage2c2a_gl_hardening.sql")) {
    sqlite.exec(stmt);
  }
  return { sqlite, db: new SqliteD1Mock(sqlite) };
}

test("Stage 2C.2A Period Reopen: vendor owner, vendor admin, customer, and inactive admin cannot reopen closed periods", async (t) => {
  const { sqlite, db } = setupHardenedGlDb(t);

  const period = await createAccountingPeriod({
    db,
    entityScope: "vendor",
    vendorId: 10,
    periodCode: "2026-11",
    actorProfileId: 2,
  });

  // Reopening an already-open period follows existing conflict behavior
  await assert.rejects(
    transitionAccountingPeriodStatus({
      db,
      periodId: period.id,
      entityScope: "vendor",
      vendorId: 10,
      targetStatus: "open",
      reason: "Already open check",
      actorProfileId: 1,
    }),
    (err) => err instanceof GlDomainError && err.status === 409 && err.code === "period_status_unchanged",
  );

  // Close the period cleanly
  await transitionAccountingPeriodStatus({
    db,
    periodId: period.id,
    entityScope: "vendor",
    vendorId: 10,
    targetStatus: "closed",
    reason: "Month end closed",
    actorProfileId: 2,
  });

  // Service-layer blocks Vendor Owner (2), Vendor Staff Admin (3), Customer (4), Inactive Admin (5) with 403
  for (const actorId of [2, 3, 4, 5]) {
    await assert.rejects(
      transitionAccountingPeriodStatus({
        db,
        periodId: period.id,
        entityScope: "vendor",
        vendorId: 10,
        targetStatus: "open",
        reason: "Unauthorized reopen attempt with reason",
        actorProfileId: actorId,
      }),
      (err) => err instanceof GlDomainError && err.status === 403 && err.code === "period_reopen_forbidden",
    );
  }

  // Raw SQLite trigger blocks reopening closed period with vendor profile_id (2)
  assert.throws(
    () =>
      sqlite.prepare(`
        UPDATE accounting_periods
        SET status = 'open',
            reopened_at = '2026-12-01T00:00:00Z',
            reopened_by_profile_id = 2,
            reopen_reason = 'Bypass attempt by vendor owner'
        WHERE id = ?
      `).run(period.id),
    /accounting_period_update_invalid/,
  );

  // Authorized Company Owner/Admin (1) without / empty reason -> rejected 400
  await assert.rejects(
    transitionAccountingPeriodStatus({
      db,
      periodId: period.id,
      entityScope: "vendor",
      vendorId: 10,
      targetStatus: "open",
      reason: "   ",
      actorProfileId: 1,
    }),
    (err) => err instanceof GlDomainError && err.status === 400 && err.code === "period_reopen_reason_required",
  );

  // Authorized Company Owner/Admin (1) with valid reason -> succeeds + audit log recorded
  const reopened = await transitionAccountingPeriodStatus({
    db,
    periodId: period.id,
    entityScope: "vendor",
    vendorId: 10,
    targetStatus: "open",
    reason: "Approved CA adjustment for delayed supplier debit note",
    actorProfileId: 1,
    requestId: "req-admin-reopen-1",
  });
  assert.equal(reopened.status, "open");
  assert.equal(reopened.reopenedByProfileId, 1);
  assert.ok(reopened.reopenedAt);
  assert.equal(reopened.reopenReason, "Approved CA adjustment for delayed supplier debit note");

  const auditEvents = await listAccountingAuditLog(db, {
    entityScope: "vendor",
    vendorId: 10,
    action: "period.reopened",
  });
  assert.equal(auditEvents.length, 1);
  assert.equal(auditEvents[0].actorProfileId, 1);
  assert.equal(auditEvents[0].targetId, period.id);
  assert.match(auditEvents[0].beforeJson, /"status":"closed"/);
  assert.match(auditEvents[0].afterJson, /"status":"open"/);
  assert.equal(auditEvents[0].reason, "Approved CA adjustment for delayed supplier debit note");

  // API-level route contract verification: vendor route blocks all closed-period reopens unconditionally (403); admin uses requireAdminProfile
  const vendorPeriodRoute = readFileSync(new URL("../app/api/vendor/gl/periods/route.ts", import.meta.url), "utf8");
  assert.match(vendorPeriodRoute, /if\s*\(existing\?\.status === "closed"\)/);
  assert.doesNotMatch(vendorPeriodRoute, /staffRole !== "owner"/);
  const adminPeriodRoute = readFileSync(new URL("../app/api/admin/gl/periods/route.ts", import.meta.url), "utf8");
  assert.equal(adminPeriodRoute.match(/requireAdminProfile\(request\)/g)?.length, 2);
  assert.equal(typeof requireAdminProfile, "function");
});

test("Stage 2C.2A Opening Balances & GST Tax Ledger: preserve drafts and enforce committed DB immutability", async (t) => {
  const { sqlite, db } = setupHardenedGlDb(t);

  await createAccountingPeriod({
    db,
    entityScope: "vendor",
    vendorId: 10,
    periodCode: "2026-11",
    actorProfileId: 2,
  });

  const cashAcct = await getChartOfAccountByCode(db, "1011");
  const equityAcct = await getChartOfAccountByCode(db, "3020");
  const arAcct = await getChartOfAccountByCode(db, "1210");
  const groupAcct = await getChartOfAccountByCode(db, "1010");

  // Direct insert into opening_balances as 'posted' or on group account rejected
  assert.throws(
    () =>
      sqlite.prepare(`
        INSERT INTO opening_balances (entity_scope, vendor_id, effective_date, account_id, debit_paise, credit_paise, status, created_by_profile_id)
        VALUES ('vendor', 10, '2026-11-01', ?, 10000, 0, 'posted', 1)
      `).run(cashAcct.id),
    /opening_balance_invalid/,
  );
  assert.throws(
    () =>
      sqlite.prepare(`
        INSERT INTO opening_balances (entity_scope, vendor_id, effective_date, account_id, debit_paise, credit_paise, status, created_by_profile_id)
        VALUES ('vendor', 10, '2026-11-01', ?, 10000, 0, 'draft', 1)
      `).run(groupAcct.id),
    /opening_balance_invalid/,
  );
  // AR control account in opening_balances requires customer party
  assert.throws(
    () =>
      sqlite.prepare(`
        INSERT INTO opening_balances (entity_scope, vendor_id, effective_date, account_id, debit_paise, credit_paise, status, created_by_profile_id)
        VALUES ('vendor', 10, '2026-11-01', ?, 5000, 0, 'draft', 1)
      `).run(arAcct.id),
    /opening_balance_invalid/,
  );

  // Legitimate draft workflow: insert -> edit -> delete unused draft works
  const draftInsert = sqlite.prepare(`
    INSERT INTO opening_balances (entity_scope, vendor_id, effective_date, account_id, debit_paise, credit_paise, source_note, status, created_by_profile_id)
    VALUES ('vendor', 10, '2026-11-01', ?, 25000, 0, 'Initial draft cash', 'draft', 1)
  `).run(cashAcct.id);
  const draftCashId = Number(draftInsert.lastInsertRowid);
  sqlite.prepare("UPDATE opening_balances SET debit_paise = 30000 WHERE id = ?").run(draftCashId);

  const deletableDraft = sqlite.prepare(`
    INSERT INTO opening_balances (entity_scope, vendor_id, effective_date, account_id, debit_paise, credit_paise, source_note, status, created_by_profile_id)
    VALUES ('vendor', 10, '2026-11-01', ?, 0, 1000, 'Temp draft row', 'draft', 1)
  `).run(equityAcct.id);
  sqlite.prepare("DELETE FROM opening_balances WHERE id = ?").run(Number(deletableDraft.lastInsertRowid));

  // Commit requires valid posted opening_balance journal
  const obJournal = await postBalancedJournalEntry({
    db,
    entityScope: "vendor",
    vendorId: 10,
    entryDate: "2026-11-01",
    entryType: "opening_balance",
    idempotencyKey: "ob-commit-test-1",
    narration: "Test audited opening cash commit",
    actorProfileId: 1,
    source: { sourceTable: "opening_balances", sourceId: draftCashId, postingEvent: "opening_commit" },
    lines: [
      { accountCode: "1011", debitPaise: 30000 },
      { accountCode: "3020", creditPaise: 30000 },
    ],
  });

  // Trying to commit draft while tampering amount fails
  assert.throws(
    () =>
      sqlite.prepare(`
        UPDATE opening_balances
        SET status = 'posted', journal_entry_id = ?, debit_paise = 99999
        WHERE id = ?
      `).run(obJournal.journalEntry.id, draftCashId),
    /opening_balances_post_invalid/,
  );

  // Valid transition draft -> posted succeeds
  sqlite.prepare(`
    UPDATE opening_balances
    SET status = 'posted', journal_entry_id = ?
    WHERE id = ?
  `).run(obJournal.journalEntry.id, draftCashId);

  // Committed opening_balance cannot be updated or deleted
  assert.throws(
    () => sqlite.prepare("UPDATE opening_balances SET debit_paise = 1 WHERE id = ?").run(draftCashId),
    /opening_balances_immutable/,
  );
  assert.throws(
    () => sqlite.prepare("DELETE FROM opening_balances WHERE id = ?").run(draftCashId),
    /opening_balances_immutable/,
  );

  // GST tax ledger committed with posted journal cannot be inserted late, updated, or deleted
  const gstPost = await postBalancedJournalEntry({
    db,
    entityScope: "vendor",
    vendorId: 10,
    entryDate: "2026-11-12",
    entryType: "system_posting",
    idempotencyKey: "gst-immut-test-1",
    narration: "Counter sale GST test",
    actorProfileId: 2,
    source: { sourceTable: "offline_sales", sourceId: 88, postingEvent: "sale_complete" },
    lines: [
      { accountCode: "1011", debitPaise: 10500 },
      { accountCode: "4120", creditPaise: 10000 },
      { accountCode: "2310", creditPaise: 250, taxComponent: "cgst_output" },
      { accountCode: "2320", creditPaise: 250, taxComponent: "sgst_output" },
    ],
    gstTaxEntries: [
      {
        direction: "output",
        taxEvent: "sale_invoice",
        documentNumber: "GST-POS-88",
        documentDate: "2026-11-12",
        supplyType: "intrastate",
        taxablePaise: 10000,
        cgstPaise: 250,
        sgstPaise: 250,
        igstPaise: 0,
      },
    ],
  });
  const gstRow = gstPost.gstTaxEntries[0];
  assert.ok(gstRow);

  assert.throws(
    () => sqlite.prepare("UPDATE gst_tax_ledger SET cgst_paise = 0 WHERE id = ?").run(gstRow.id),
    /gst_tax_ledger_immutable/,
  );
  assert.throws(
    () => sqlite.prepare("DELETE FROM gst_tax_ledger WHERE id = ?").run(gstRow.id),
    /gst_tax_ledger_immutable/,
  );
  assert.throws(
    () =>
      sqlite.prepare(`
        INSERT INTO gst_tax_ledger (journal_entry_id, vendor_id, direction, tax_event, document_number, document_date, supply_type, taxable_paise, cgst_paise, sgst_paise, igst_paise)
        VALUES (?, 10, 'output', 'sale_invoice', 'GST-FORGE', '2026-11-12', 'intrastate', 100, 5, 5, 0)
      `).run(gstPost.journalEntry.id),
    /gst_tax_ledger_not_draft/,
  );
});

test("Stage 2C.2A COD Rider (1120): enforces party_type='rider' and party_id while preserving AR/AP validation", async (t) => {
  const { db } = setupHardenedGlDb(t);

  await createAccountingPeriod({
    db,
    entityScope: "platform",
    periodCode: "2026-11",
    actorProfileId: 1,
  });

  // Missing partyId/partyType on 1120 -> rejected 400
  await assert.rejects(
    postBalancedJournalEntry({
      db,
      entityScope: "platform",
      entryDate: "2026-11-15",
      entryType: "system_posting",
      idempotencyKey: "cod-missing-party-1",
      narration: "COD without rider party",
      actorProfileId: 1,
      source: { sourceTable: "orders", sourceId: 301, postingEvent: "cod_collect" },
      lines: [
        { accountCode: "1120", debitPaise: 45000 },
        { accountCode: "2200", creditPaise: 45000 },
      ],
    }),
    (err) => err instanceof GlDomainError && err.status === 400 && err.code === "je_control_party_required",
  );

  // Wrong partyType on 1120 -> rejected 400
  await assert.rejects(
    postBalancedJournalEntry({
      db,
      entityScope: "platform",
      entryDate: "2026-11-15",
      entryType: "system_posting",
      idempotencyKey: "cod-wrong-party-1",
      narration: "COD with customer instead of rider",
      actorProfileId: 1,
      source: { sourceTable: "orders", sourceId: 302, postingEvent: "cod_collect" },
      lines: [
        { accountCode: "1120", debitPaise: 45000, partyType: "customer", partyId: 7 },
        { accountCode: "2200", creditPaise: 45000 },
      ],
    }),
    (err) => err instanceof GlDomainError && err.status === 400 && err.code === "je_control_party_required",
  );

  // Valid rider party passes & reversal preserves rider party dimensions
  const codPosted = await postBalancedJournalEntry({
    db,
    entityScope: "platform",
    entryDate: "2026-11-15",
    entryType: "system_posting",
    idempotencyKey: "cod-valid-rider-1",
    narration: "COD cash collected by rider agent #55",
    actorProfileId: 1,
    source: { sourceTable: "orders", sourceId: 303, postingEvent: "cod_collect" },
    lines: [
      { accountCode: "1120", debitPaise: 45000, partyType: "rider", partyId: 55 },
      { accountCode: "2200", creditPaise: 45000, partyType: "platform" },
    ],
  });
  assert.equal(codPosted.lines[0].accountCode, "1120");
  assert.equal(codPosted.lines[0].partyType, "rider");
  assert.equal(codPosted.lines[0].partyId, 55);

  const codRev = await reverseJournalEntry({
    db,
    journalEntryId: codPosted.journalEntry.id,
    entityScope: "platform",
    reversalDate: "2026-11-16",
    reason: "Reversing test COD custody entry",
    idempotencyKey: "cod-valid-rider-rev-1",
    actorProfileId: 1,
  });
  assert.equal(codRev.reversal.lines[0].partyType, "rider");
  assert.equal(codRev.reversal.lines[0].partyId, 55);
  assert.equal(codRev.reversal.lines[0].creditPaise, 45000);

  // Confirm AP (2011) still enforces supplier party cleanly
  await createAccountingPeriod({
    db,
    entityScope: "vendor",
    vendorId: 10,
    periodCode: "2026-11",
    actorProfileId: 2,
  });
  await assert.rejects(
    postBalancedJournalEntry({
      db,
      entityScope: "vendor",
      vendorId: 10,
      entryDate: "2026-11-15",
      entryType: "system_posting",
      idempotencyKey: "ap-preserve-check-1",
      narration: "Supplier AP without supplier party",
      actorProfileId: 2,
      source: { sourceTable: "supplier_payments", sourceId: 304, postingEvent: "pay" },
      lines: [
        { accountCode: "2011", debitPaise: 10000 },
        { accountCode: "1013", creditPaise: 10000 },
      ],
    }),
    (err) => err instanceof GlDomainError && err.status === 400 && err.code === "je_control_party_required",
  );
});

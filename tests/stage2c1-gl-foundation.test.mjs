import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  createAccountingPeriod,
  defaultMonthDateRange,
  fiscalYearForPeriodCode,
  listAccountingPeriods,
  transitionAccountingPeriodStatus,
} from "../lib/accounting-periods.ts";
import {
  CANONICAL_COA_ACCOUNTS,
  createChartOfAccount,
  getChartOfAccountByCode,
  listChartOfAccounts,
  seedDefaultChartOfAccounts,
  setChartOfAccountStatus,
} from "../lib/chart-of-accounts.ts";
import {
  commitDraftJournalEntry,
  createDraftJournalEntry,
  getJournalEntryDetail,
  listAccountingAuditLog,
  listJournalEntries,
  postBalancedJournalEntry,
  reverseJournalEntry,
  validateDraftJournalEntry,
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

function setupGlDatabase(t) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE account_profiles (
      id INTEGER PRIMARY KEY,
      auth_user_id TEXT,
      name TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'vendor',
      status TEXT NOT NULL DEFAULT 'active'
    );
    CREATE TABLE vendors (
      id INTEGER PRIMARY KEY,
      business_name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active'
    );
    CREATE TABLE entity_sequences (
      entity_name TEXT PRIMARY KEY NOT NULL,
      last_value INTEGER NOT NULL DEFAULT 0
    );
    INSERT INTO account_profiles (id, auth_user_id, name, role, status) VALUES
      (1, 'auth:admin', 'Platform Finance Admin', 'admin', 'active'),
      (2, 'auth:vendor1', 'Vendor One Owner', 'vendor', 'active'),
      (3, 'auth:vendor2', 'Vendor Two Owner', 'vendor', 'active');
    INSERT INTO vendors (id, business_name) VALUES
      (10, 'MedFirst Pharmacy'),
      (20, 'CarePlus Pharmacy');
  `);

  for (const stmt of migrationStatements("../drizzle/0051_stage2c_gl_foundation.sql")) {
    sqlite.exec(stmt);
  }
  for (const stmt of migrationStatements("../drizzle/0052_stage2c2a_gl_hardening.sql")) {
    sqlite.exec(stmt);
  }
  return { sqlite, db: new SqliteD1Mock(sqlite) };
}

test("Stage 2C.1 CoA: canonical seeding is complete and idempotent", async (t) => {
  const { db } = setupGlDatabase(t);
  const initialAccounts = await listChartOfAccounts(db, { entityScope: "all" });
  assert.equal(initialAccounts.length, CANONICAL_COA_ACCOUNTS.length);
  assert.equal(initialAccounts.length, 76);

  const reseeded = await seedDefaultChartOfAccounts(db);
  assert.equal(reseeded.total, 76);

  const afterAccounts = await listChartOfAccounts(db, { entityScope: "all" });
  assert.equal(afterAccounts.length, 76);

  const cgstInput = await getChartOfAccountByCode(db, "1511");
  const blockedItc = await getChartOfAccountByCode(db, "5910");
  const arControl = await getChartOfAccountByCode(db, "1210");
  const apControl = await getChartOfAccountByCode(db, "2011");
  assert.ok(cgstInput && blockedItc && arControl && apControl);
  assert.equal(cgstInput.controlSubledger, "gst_input");
  assert.equal(arControl.controlSubledger, "customer_ar");
  assert.equal(apControl.controlSubledger, "supplier_ap");
  assert.equal(blockedItc.accountType, "expense");
});

test("Stage 2C.1 CoA: enforces duplicate, parent/group, scope, and deactivation guards", async (t) => {
  const { sqlite, db } = setupGlDatabase(t);

  await assert.rejects(
    createChartOfAccount({
      db,
      actorProfileId: 1,
      code: "1011",
      parentCode: "1010",
      name: "Duplicate Counter Cash",
      subType: "cash",
      entityScope: "vendor",
    }),
    (err) => err instanceof GlDomainError && err.status === 409 && err.code === "coa_duplicate_code",
  );

  // Invalid non-group parent
  await assert.rejects(
    createChartOfAccount({
      db,
      actorProfileId: 1,
      code: "1019",
      parentCode: "1011",
      name: "Invalid Child Under Leaf",
      subType: "cash",
      entityScope: "vendor",
    }),
    (err) => err instanceof GlDomainError && err.status === 409 && err.code === "coa_parent_not_group",
  );

  // Scope conflict with vendor-only parent 1200
  await assert.rejects(
    createChartOfAccount({
      db,
      actorProfileId: 1,
      code: "1299",
      parentCode: "1200",
      name: "Platform AR Invalid Under Vendor Group",
      subType: "other_ar",
      entityScope: "platform",
    }),
    (err) => err instanceof GlDomainError && err.status === 409 && err.code === "coa_scope_conflict",
  );

  // Create valid custom platform-only leaf account and custom vendor-compatible account
  const platformOnly = await createChartOfAccount({
    db,
    actorProfileId: 1,
    code: "5241",
    parentCode: "5200",
    name: "Cloud WAF Custom Expense",
    subType: "tech_waf",
    entityScope: "platform",
  });
  assert.equal(platformOnly.systemLocked, 0);
  assert.equal(platformOnly.isGroup, 0);

  // System-locked CoA account cannot be deactivated or deleted
  const coreCash = await getChartOfAccountByCode(db, "1011");
  await assert.rejects(
    setChartOfAccountStatus({
      db,
      actorProfileId: 1,
      accountId: coreCash.id,
      active: false,
      reason: "Attempted system deactivate",
    }),
    (err) => err instanceof GlDomainError && err.status === 409 && err.code === "coa_system_locked",
  );
  assert.throws(
    () => sqlite.prepare("DELETE FROM chart_of_accounts WHERE id = ?").run(coreCash.id),
    /coa_delete_blocked/,
  );

  // Custom account can be deactivated, then posting to it is blocked
  const deactivated = await setChartOfAccountStatus({
    db,
    actorProfileId: 1,
    accountId: platformOnly.id,
    active: false,
    reason: "Retiring temporary WAF expense sub-account",
  });
  assert.equal(deactivated.active, 0);

  await createAccountingPeriod({
    db,
    entityScope: "platform",
    periodCode: "2026-11",
    actorProfileId: 1,
  });

  await assert.rejects(
    postBalancedJournalEntry({
      db,
      entityScope: "platform",
      entryDate: "2026-11-10",
      entryType: "manual_adjustment",
      idempotencyKey: "coa-inactive-test-1",
      narration: "Attempt posting to inactive account",
      actorProfileId: 1,
      source: { sourceTable: "expenses", sourceId: 901, postingEvent: "manual_test" },
      lines: [
        { accountCode: "5241", debitPaise: 5000 },
        { accountCode: "1012", creditPaise: 5000 },
      ],
    }),
    (err) => err instanceof GlDomainError && err.status === 409 && err.code === "coa_account_inactive",
  );
});

test("Stage 2C.1 Accounting Periods: FY rules, non-overlap, soft_closed, closed, and audited reopen", async (t) => {
  const { sqlite, db } = setupGlDatabase(t);

  assert.equal(fiscalYearForPeriodCode("2026-04"), "FY2026-27");
  assert.equal(fiscalYearForPeriodCode("2027-03"), "FY2026-27");
  assert.equal(fiscalYearForPeriodCode("2026-03"), "FY2025-26");
  assert.deepEqual(defaultMonthDateRange("2028-02"), { startDate: "2028-02-01", endDate: "2028-02-29" });

  // Zero periods auto-created without explicit creation
  const initialPeriods = await listAccountingPeriods(db, { entityScope: "vendor", vendorId: 10 });
  assert.equal(initialPeriods.length, 0);

  // Posting without period fails cleanly
  await assert.rejects(
    postBalancedJournalEntry({
      db,
      entityScope: "vendor",
      vendorId: 10,
      entryDate: "2026-11-05",
      entryType: "manual_adjustment",
      idempotencyKey: "period-missing-1",
      narration: "Posting without period",
      actorProfileId: 2,
      source: { sourceTable: "manual_journals", sourceId: 1, postingEvent: "manual_post" },
      lines: [
        { accountCode: "1011", debitPaise: 1000 },
        { accountCode: "3010", creditPaise: 1000 },
      ],
    }),
    (err) => err instanceof GlDomainError && err.status === 409 && err.code === "accounting_period_missing",
  );

  const periodNov = await createAccountingPeriod({
    db,
    entityScope: "vendor",
    vendorId: 10,
    periodCode: "2026-11",
    actorProfileId: 2,
  });
  assert.equal(periodNov.fiscalYear, "FY2026-27");
  assert.equal(periodNov.startDate, "2026-11-01");
  assert.equal(periodNov.endDate, "2026-11-30");
  assert.equal(periodNov.status, "open");

  // Duplicate or overlapping period rejected
  await assert.rejects(
    createAccountingPeriod({
      db,
      entityScope: "vendor",
      vendorId: 10,
      periodCode: "2026-11",
      startDate: "2026-11-15",
      endDate: "2026-11-20",
      actorProfileId: 2,
    }),
    (err) => err instanceof GlDomainError && err.status === 409 && err.code === "accounting_period_overlap",
  );

  // Soft-close allows manual_adjustment, rejects system_posting
  const softClosed = await transitionAccountingPeriodStatus({
    db,
    periodId: periodNov.id,
    entityScope: "vendor",
    vendorId: 10,
    targetStatus: "soft_closed",
    reason: "Month-end cutoff under review",
    actorProfileId: 2,
  });
  assert.equal(softClosed.status, "soft_closed");

  await assert.rejects(
    postBalancedJournalEntry({
      db,
      entityScope: "vendor",
      vendorId: 10,
      entryDate: "2026-11-12",
      entryType: "system_posting",
      idempotencyKey: "soft-close-block-sys-1",
      narration: "System posting during soft_closed period",
      actorProfileId: 2,
      source: { sourceTable: "offline_sales", sourceId: 11, postingEvent: "sale_complete" },
      lines: [
        { accountCode: "1011", debitPaise: 2500 },
        { accountCode: "4120", creditPaise: 2500 },
      ],
    }),
    (err) => err instanceof GlDomainError && err.status === 409 && err.code === "accounting_period_soft_closed",
  );

  const manualInSoftClose = await postBalancedJournalEntry({
    db,
    entityScope: "vendor",
    vendorId: 10,
    entryDate: "2026-11-30",
    entryType: "manual_adjustment",
    idempotencyKey: "soft-close-allow-adj-1",
    narration: "Accrued electricity closing adjustment",
    actorProfileId: 2,
    source: { sourceTable: "manual_journals", sourceId: 12, postingEvent: "month_end_adj" },
    lines: [
      { accountCode: "5210", debitPaise: 4200 },
      { accountCode: "2012", creditPaise: 4200 },
    ],
  });
  assert.equal(manualInSoftClose.journalEntry.status, "posted");

  // Close period
  const closed = await transitionAccountingPeriodStatus({
    db,
    periodId: periodNov.id,
    entityScope: "vendor",
    vendorId: 10,
    targetStatus: "closed",
    reason: "Finalized November close",
    actorProfileId: 2,
  });
  assert.equal(closed.status, "closed");

  // Closed period rejects even manual adjustments
  await assert.rejects(
    postBalancedJournalEntry({
      db,
      entityScope: "vendor",
      vendorId: 10,
      entryDate: "2026-11-18",
      entryType: "manual_adjustment",
      idempotencyKey: "closed-block-adj-1",
      narration: "Blocked adjustment inside closed period",
      actorProfileId: 2,
      source: { sourceTable: "manual_journals", sourceId: 13, postingEvent: "blocked_adj" },
      lines: [
        { accountCode: "5210", debitPaise: 1000 },
        { accountCode: "1011", creditPaise: 1000 },
      ],
    }),
    (err) => err instanceof GlDomainError && err.status === 409 && err.code === "accounting_period_closed",
  );

  // Reopen closed period without reason blocked both in service and DB trigger
  await assert.rejects(
    transitionAccountingPeriodStatus({
      db,
      periodId: periodNov.id,
      entityScope: "vendor",
      vendorId: 10,
      targetStatus: "open",
      reason: "no",
      actorProfileId: 1,
    }),
    (err) => err instanceof GlDomainError && err.status === 400 && err.code === "period_reopen_reason_required",
  );
  assert.throws(
    () => sqlite.prepare("UPDATE accounting_periods SET status = 'open', reopen_reason = '' WHERE id = ?").run(periodNov.id),
    /accounting_period_update_invalid/,
  );

  const reopened = await transitionAccountingPeriodStatus({
    db,
    periodId: periodNov.id,
    entityScope: "vendor",
    vendorId: 10,
    targetStatus: "open",
    reason: "Late supplier credit note received after Nov GSTR-2B check",
    actorProfileId: 1,
  });
  assert.equal(reopened.status, "open");
  assert.equal(reopened.reopenReason, "Late supplier credit note received after Nov GSTR-2B check");

  const periodAudits = await listAccountingAuditLog(db, { entityScope: "vendor", vendorId: 10 });
  assert.ok(periodAudits.some((e) => e.action === "period.reopened" && e.reason.includes("GSTR-2B")));
});

test("Stage 2C.1 Journal Validation: rejects malformed, unbalanced, group, scope, and missing-party entries", async (t) => {
  const { db } = setupGlDatabase(t);
  await createAccountingPeriod({ db, entityScope: "vendor", vendorId: 10, periodCode: "2026-11", actorProfileId: 2 });
  await createAccountingPeriod({ db, entityScope: "platform", periodCode: "2026-11", actorProfileId: 1 });
  const platformOnly = await createChartOfAccount({
    db,
    actorProfileId: 1,
    code: "5249",
    parentCode: "5200",
    name: "Platform Gateway Reconciliation Fee",
    subType: "platform_fee",
    entityScope: "platform",
  });

  // 1. Unbalanced entry
  await assert.rejects(
    postBalancedJournalEntry({
      db,
      entityScope: "vendor",
      vendorId: 10,
      entryDate: "2026-11-15",
      entryType: "system_posting",
      idempotencyKey: "val-unbalanced-1",
      narration: "Unbalanced sample",
      actorProfileId: 2,
      source: { sourceTable: "offline_sales", sourceId: 1, postingEvent: "completed" },
      lines: [
        { accountCode: "1011", debitPaise: 5000 },
        { accountCode: "4120", creditPaise: 4999 },
      ],
    }),
    (err) => err instanceof GlDomainError && err.status === 400 && err.code === "je_unbalanced",
  );

  // 2. Zero / negative / both-sides positive lines
  await assert.rejects(
    postBalancedJournalEntry({
      db,
      entityScope: "vendor",
      vendorId: 10,
      entryDate: "2026-11-15",
      entryType: "system_posting",
      idempotencyKey: "val-negative-1",
      narration: "Negative amount line",
      actorProfileId: 2,
      source: { sourceTable: "offline_sales", sourceId: 2, postingEvent: "completed" },
      lines: [
        { accountCode: "1011", debitPaise: -100 },
        { accountCode: "4120", creditPaise: -100 },
      ],
    }),
    (err) => err instanceof GlDomainError && err.status === 400 && err.code === "je_invalid_amount",
  );
  await assert.rejects(
    postBalancedJournalEntry({
      db,
      entityScope: "vendor",
      vendorId: 10,
      entryDate: "2026-11-15",
      entryType: "system_posting",
      idempotencyKey: "val-both-sides-1",
      narration: "Both sides positive",
      actorProfileId: 2,
      source: { sourceTable: "offline_sales", sourceId: 3, postingEvent: "completed" },
      lines: [
        { accountCode: "1011", debitPaise: 100, creditPaise: 100 },
        { accountCode: "4120", creditPaise: 100 },
      ],
    }),
    (err) => err instanceof GlDomainError && err.status === 400 && err.code === "je_invalid_line_sides",
  );

  // 3. Missing source / narration
  await assert.rejects(
    postBalancedJournalEntry({
      db,
      entityScope: "vendor",
      vendorId: 10,
      entryDate: "2026-11-15",
      entryType: "manual_adjustment",
      idempotencyKey: "val-missing-src-1",
      narration: "Missing source link",
      actorProfileId: 2,
      source: null,
      lines: [
        { accountCode: "1011", debitPaise: 500 },
        { accountCode: "3010", creditPaise: 500 },
      ],
    }),
    (err) => err instanceof GlDomainError && err.status === 400 && err.code === "je_missing_source",
  );
  await assert.rejects(
    postBalancedJournalEntry({
      db,
      entityScope: "vendor",
      vendorId: 10,
      entryDate: "2026-11-15",
      entryType: "manual_adjustment",
      idempotencyKey: "val-missing-nar-1",
      narration: " ",
      actorProfileId: 2,
      source: { sourceTable: "manual_journals", sourceId: 5, postingEvent: "manual" },
      lines: [
        { accountCode: "1011", debitPaise: 500 },
        { accountCode: "3010", creditPaise: 500 },
      ],
    }),
    (err) => err instanceof GlDomainError && err.status === 400 && err.code === "je_invalid_narration",
  );

  // 4. Group header account rejected
  await assert.rejects(
    postBalancedJournalEntry({
      db,
      entityScope: "vendor",
      vendorId: 10,
      entryDate: "2026-11-15",
      entryType: "manual_adjustment",
      idempotencyKey: "val-group-acct-1",
      narration: "Posting into group header",
      actorProfileId: 2,
      source: { sourceTable: "manual_journals", sourceId: 6, postingEvent: "manual" },
      lines: [
        { accountCode: "1010", debitPaise: 500 },
        { accountCode: "3010", creditPaise: 500 },
      ],
    }),
    (err) => err instanceof GlDomainError && err.status === 409 && err.code === "coa_group_account_forbidden",
  );

  // 5. Scope mismatch (vendor posting to platform-only leaf, and platform posting to vendor-only leaf)
  await assert.rejects(
    postBalancedJournalEntry({
      db,
      entityScope: "vendor",
      vendorId: 10,
      entryDate: "2026-11-15",
      entryType: "manual_adjustment",
      idempotencyKey: "val-scope-v2p-1",
      narration: "Vendor using platform-only account",
      actorProfileId: 2,
      source: { sourceTable: "manual_journals", sourceId: 7, postingEvent: "manual" },
      lines: [
        { accountCode: platformOnly.code, debitPaise: 500 },
        { accountCode: "1011", creditPaise: 500 },
      ],
    }),
    (err) => err instanceof GlDomainError && err.status === 409 && err.code === "coa_scope_mismatch",
  );
  await assert.rejects(
    postBalancedJournalEntry({
      db,
      entityScope: "platform",
      entryDate: "2026-11-15",
      entryType: "manual_adjustment",
      idempotencyKey: "val-scope-p2v-1",
      narration: "Platform using vendor-only revenue",
      actorProfileId: 1,
      source: { sourceTable: "manual_journals", sourceId: 8, postingEvent: "manual" },
      lines: [
        { accountCode: "1012", debitPaise: 500 },
        { accountCode: "4110", creditPaise: 500 },
      ],
    }),
    (err) => err instanceof GlDomainError && err.status === 409 && err.code === "coa_scope_mismatch",
  );

  // 6. Control account 1210 AR / 2011 AP without party_id rejected
  await assert.rejects(
    postBalancedJournalEntry({
      db,
      entityScope: "vendor",
      vendorId: 10,
      entryDate: "2026-11-15",
      entryType: "system_posting",
      idempotencyKey: "val-missing-party-1",
      narration: "AR without customer party",
      actorProfileId: 2,
      source: { sourceTable: "offline_sales", sourceId: 9, postingEvent: "credit_sale" },
      lines: [
        { accountCode: "1210", debitPaise: 1200 },
        { accountCode: "4120", creditPaise: 1200 },
      ],
    }),
    (err) => err instanceof GlDomainError && err.status === 400 && err.code === "je_control_party_required",
  );
});

test("Stage 2C.1 Draft->Validate->Commit, Immutability, and Single-Reversal Workflow", async (t) => {
  const { sqlite, db } = setupGlDatabase(t);
  const periodNov = await createAccountingPeriod({
    db,
    entityScope: "vendor",
    vendorId: 10,
    periodCode: "2026-11",
    actorProfileId: 2,
  });

  // Draft creation -> validate -> commit
  const draft = await createDraftJournalEntry({
    db,
    entityScope: "vendor",
    vendorId: 10,
    entryDate: "2026-11-20",
    entryType: "system_posting",
    idempotencyKey: "draft-flow-sale-1",
    narration: "Counter POS sale with CGST + SGST and customer AR",
    actorProfileId: 2,
    source: { sourceTable: "offline_sales", sourceId: 501, postingEvent: "sale_completed" },
    lines: [
      { accountCode: "1210", debitPaise: 11200, partyType: "customer", partyId: 77, lineMemo: "Customer credit" },
      { accountCode: "4120", creditPaise: 10000, lineMemo: "Taxable retail sales" },
      { accountCode: "2310", creditPaise: 600, taxComponent: "cgst_output" },
      { accountCode: "2320", creditPaise: 600, taxComponent: "sgst_output" },
    ],
    gstTaxEntries: [
      {
        direction: "output",
        taxEvent: "sale_invoice",
        documentNumber: "GST-POS-501",
        documentDate: "2026-11-20",
        supplyType: "intrastate",
        taxablePaise: 10000,
        cgstPaise: 600,
        sgstPaise: 600,
        igstPaise: 0,
      },
    ],
  });
  assert.equal(draft.journalEntry.status, "draft");
  assert.equal(draft.lines.length, 4);

  const validation = await validateDraftJournalEntry(db, {
    journalEntryId: draft.journalEntry.id,
    entityScope: "vendor",
    vendorId: 10,
  });
  assert.equal(validation.totalDebitPaise, 11200);
  assert.equal(validation.totalCreditPaise, 11200);

  const posted = await commitDraftJournalEntry({
    db,
    journalEntryId: draft.journalEntry.id,
    entityScope: "vendor",
    vendorId: 10,
    actorProfileId: 2,
  });
  assert.equal(posted.journalEntry.status, "posted");
  assert.equal(posted.journalEntry.totalDebitPaise, 11200);
  assert.equal(posted.gstTaxEntries.length, 1);

  const fetchedSameVendor = await getJournalEntryDetail(db, {
    journalEntryId: posted.journalEntry.id,
    entityScope: "vendor",
    vendorId: 10,
  });
  const fetchedOtherVendor = await getJournalEntryDetail(db, {
    journalEntryId: posted.journalEntry.id,
    entityScope: "vendor",
    vendorId: 20,
  });
  assert.equal(fetchedSameVendor?.lines.length, 4);
  assert.equal(fetchedOtherVendor, null);

  // DB Immutability on posted journal header, lines, sources, and audit log
  assert.throws(
    () => sqlite.prepare("UPDATE journal_entries SET narration = 'Tampered' WHERE id = ?").run(posted.journalEntry.id),
    /journal_entry_immutable/,
  );
  assert.throws(
    () => sqlite.prepare("DELETE FROM journal_entries WHERE id = ?").run(posted.journalEntry.id),
    /journal_entry_immutable/,
  );
  assert.throws(
    () => sqlite.prepare("UPDATE journal_entry_lines SET debit_paise = 99999 WHERE journal_entry_id = ?").run(posted.journalEntry.id),
    /journal_entry_immutable/,
  );
  assert.throws(
    () => sqlite.prepare("DELETE FROM journal_entry_lines WHERE journal_entry_id = ?").run(posted.journalEntry.id),
    /journal_entry_immutable/,
  );
  assert.throws(
    () => sqlite.prepare("DELETE FROM journal_entry_sources WHERE journal_entry_id = ?").run(posted.journalEntry.id),
    /journal_entry_immutable/,
  );
  assert.throws(
    () => sqlite.prepare("DELETE FROM accounting_audit_log").run(),
    /accounting_audit_log_immutable/,
  );

  // Reversal succeeds once in open (or soft_closed) period, creates exact mirror opposite lines
  await transitionAccountingPeriodStatus({
    db,
    periodId: periodNov.id,
    entityScope: "vendor",
    vendorId: 10,
    targetStatus: "soft_closed",
    actorProfileId: 2,
  });

  const rev = await reverseJournalEntry({
    db,
    journalEntryId: posted.journalEntry.id,
    entityScope: "vendor",
    vendorId: 10,
    reversalDate: "2026-11-25",
    reason: "Voiding erroneously recorded credit counter bill",
    idempotencyKey: "rev-sale-501-once",
    actorProfileId: 2,
  });
  assert.equal(rev.replayed, false);
  assert.equal(rev.reversedJournal.status, "reversed");
  assert.equal(rev.reversedJournal.reversedByJournalId, rev.reversal.journalEntry.id);
  assert.equal(rev.reversal.journalEntry.reversesJournalId, posted.journalEntry.id);
  assert.equal(rev.reversal.journalEntry.status, "posted");
  assert.equal(rev.reversal.journalEntry.totalDebitPaise, 11200);
  assert.equal(rev.reversal.lines[0].accountCode, "1210");
  assert.equal(rev.reversal.lines[0].creditPaise, 11200);
  assert.equal(rev.reversal.lines[0].debitPaise, 0);
  assert.equal(rev.reversal.lines[1].accountCode, "4120");
  assert.equal(rev.reversal.lines[1].debitPaise, 10000);

  // Repeating with SAME idempotencyKey returns replay safely
  const revReplay = await reverseJournalEntry({
    db,
    journalEntryId: posted.journalEntry.id,
    entityScope: "vendor",
    vendorId: 10,
    reversalDate: "2026-11-25",
    reason: "Voiding erroneously recorded credit counter bill",
    idempotencyKey: "rev-sale-501-once",
    actorProfileId: 2,
  });
  assert.equal(revReplay.replayed, true);

  // Second reversal with a NEW key is rejected
  await assert.rejects(
    reverseJournalEntry({
      db,
      journalEntryId: posted.journalEntry.id,
      entityScope: "vendor",
      vendorId: 10,
      reversalDate: "2026-11-25",
      reason: "Attempt duplicate second reversal",
      idempotencyKey: "rev-sale-501-twice",
      actorProfileId: 2,
    }),
    (err) => err instanceof GlDomainError && err.status === 409 && err.code === "je_already_reversed",
  );
});

test("Stage 2C.1 Idempotency, Concurrency, and DB Atomicity Rollback", async (t) => {
  const { sqlite, db } = setupGlDatabase(t);
  await createAccountingPeriod({ db, entityScope: "vendor", vendorId: 10, periodCode: "2026-11", actorProfileId: 2 });

  const basePayload = {
    db,
    entityScope: "vendor",
    vendorId: 10,
    entryDate: "2026-11-22",
    entryType: "system_posting",
    idempotencyKey: "sup-pay-9001",
    narration: "Supplier invoice settlement via bank",
    actorProfileId: 2,
    source: { sourceTable: "supplier_payments", sourceId: 9001, postingEvent: "payment_completed" },
    lines: [
      { accountCode: "2011", debitPaise: 25000, partyType: "supplier", partyId: 44 },
      { accountCode: "1013", creditPaise: 25000 },
    ],
  };

  const first = await postBalancedJournalEntry(basePayload);
  assert.equal(first.replayed, false);

  // Identical retry -> idempotent replay
  const second = await postBalancedJournalEntry(basePayload);
  assert.equal(second.replayed, true);
  assert.equal(second.journalEntry.id, first.journalEntry.id);

  // Conflicting payload on same idempotencyKey -> 409
  await assert.rejects(
    postBalancedJournalEntry({
      ...basePayload,
      lines: [
        { accountCode: "2011", debitPaise: 25500, partyType: "supplier", partyId: 44 },
        { accountCode: "1013", creditPaise: 25500 },
      ],
    }),
    (err) => err instanceof GlDomainError && err.status === 409 && err.code === "idempotency_conflict",
  );

  // Duplicate source with DIFFERENT idempotencyKey -> blocked cleanly
  await assert.rejects(
    postBalancedJournalEntry({
      ...basePayload,
      idempotencyKey: "sup-pay-9001-second-key",
    }),
    (err) => err instanceof GlDomainError && err.status === 409 && err.code === "duplicate_source_posting",
  );

  // Atomicity: raw DB trigger aborts direct 'posted' insert and rolls back any multi-statement batch
  const periodRow = sqlite.prepare("SELECT id FROM accounting_periods WHERE vendor_id = 10 LIMIT 1").get();
  const countBefore = sqlite.prepare("SELECT COUNT(*) AS count FROM journal_entries").get().count;
  await assert.rejects(
    db.batch([
      db.prepare(`
        INSERT INTO journal_entries (
          id, journal_number, entity_scope, vendor_id, period_id, entry_date, entry_type,
          idempotency_key, request_fingerprint, narration, status,
          total_debit_paise, total_credit_paise, created_by_profile_id
        ) VALUES (999, 'JE-202611-000999', 'vendor', 10, ?, '2026-11-22', 'manual_adjustment',
          'atomicity-test-key', 'fp', 'Atomic rollback test', 'draft', 0, 0, 2)
      `).bind(periodRow.id),
      // Intentionally omit journal_entry_sources + lines -> post guard aborts -> whole batch rolls back!
      db.prepare(`
        UPDATE journal_entries
        SET status = 'posted', total_debit_paise = 100, total_credit_paise = 100,
            posted_by_profile_id = 2, posted_at = '2026-11-22T00:00:00Z'
        WHERE id = 999
      `),
    ]),
    /journal_entry_post_invalid/,
  );
  const countAfter = sqlite.prepare("SELECT COUNT(*) AS count FROM journal_entries").get().count;
  assert.equal(countAfter, countBefore, "Failed atomic batch must leave zero orphan draft rows");

  const list = await listJournalEntries(db, { entityScope: "vendor", vendorId: 10 });
  assert.equal(list.length, 1);
});

test("Stage 2C.1 RBAC & Tenant Isolation Contracts", () => {
  const vendorAccess = readFileSync(new URL("../lib/vendor-access.ts", import.meta.url), "utf8");
  for (const perm of [
    '"accounts.read"',
    '"accounts.write"',
    '"accounts.periods.manage"',
    '"accounts.reverse"',
    '"accounts.audit.read"',
  ]) {
    assert.match(vendorAccess, new RegExp(perm.replace(".", "\\.")));
  }
  const counterLine = vendorAccess.match(/counter_staff:\s*\[[^\]]+\]/)?.[0] ?? "";
  assert.doesNotMatch(counterLine, /accounts\./);
  const deliveryLine = vendorAccess.match(/delivery_coordinator:\s*\[[^\]]+\]/)?.[0] ?? "";
  assert.doesNotMatch(deliveryLine, /accounts\./);

  for (const routePath of [
    "../app/api/vendor/gl/accounts/route.ts",
    "../app/api/vendor/gl/periods/route.ts",
    "../app/api/vendor/gl/journals/route.ts",
    "../app/api/vendor/gl/journals/[id]/route.ts",
    "../app/api/vendor/gl/journals/[id]/reverse/route.ts",
    "../app/api/vendor/gl/audit/route.ts",
  ]) {
    const src = readFileSync(new URL(routePath, import.meta.url), "utf8");
    assert.match(src, /requireVendorPermission\(request,/);
    assert.match(src, /glJson|glErrorResponse/);
  }
});

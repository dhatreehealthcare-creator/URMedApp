"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Download, Lock, RefreshCw } from "lucide-react";
import { authenticatedFetch } from "./marketplace-client";
import styles from "./admin-screens.module.css";

type Check = { key: string; label: string; ok: boolean | null; detail: string };
type Ready = {
  checks: Check[]; mode: "legacy" | "gl"; hasPostedEntries: boolean;
  reports: { trialBalance: "draft" | "empty"; profitAndLoss: "draft" | "empty"; balanceSheet: "locked" | "draft"; ledger: "open" };
  accounts: Array<{ code: string; name: string; accountType: string }>;
};
type Line = { code: string; name: string; amountPaise: number };
type Payload = {
  error?: string; ready: Ready; fromDate: string; toDate: string;
  trialBalance?: { asOf: string; rows: Array<{ code: string; name: string; debitPaise: number; creditPaise: number }>; totalDebitPaise: number; totalCreditPaise: number; differencePaise: number; balanced: boolean };
  profitAndLoss?: { income: Line[]; costs: Line[]; totalIncomePaise: number; totalCostsPaise: number; profitPaise: number };
  balanceSheet?: { owns: Line[]; owes: Line[]; yours: Line[]; totalOwnsPaise: number; totalOwesPaise: number; totalYoursPaise: number; differencePaise: number; balanced: boolean };
  ledger?: { account: { code: string; name: string }; openingPaise: number; closingPaise: number; truncated: boolean; entries: Array<{ journalNumber: string; entryDate: string; narration: string; memo: string; debitPaise: number; creditPaise: number; balancePaise: number; status: string; source: string }> };
};
type View = "home" | "trial_balance" | "profit_loss" | "balance_sheet" | "ledger";

const inr = (paise: number) => `${paise < 0 ? "-" : ""}₹${(Math.abs(paise) / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const today = () => new Date().toISOString().slice(0, 10);
const monthStart = () => `${today().slice(0, 8)}01`;

function csvCell(value: string | number) { const text = String(value); return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text; }
function download(name: string, rows: Array<Array<string | number>>) {
  const blob = new Blob([`﻿${rows.map((row) => row.map(csvCell).join(",")).join("\n")}`], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url; link.download = name; link.click();
  URL.revokeObjectURL(url);
}
const rupees = (paise: number) => (paise / 100).toFixed(2);

export function AdminAccountingReports({ onHome }: { onHome: () => void }) {
  const [view, setView] = useState<View>("home");
  const [fromDate, setFromDate] = useState(monthStart);
  const [toDate, setToDate] = useState(today);
  const [accountCode, setAccountCode] = useState("");
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const params = new URLSearchParams({ report: view === "home" ? "overview" : view, fromDate, toDate });
      if (view === "ledger" && accountCode) params.set("accountCode", accountCode);
      if (view === "ledger" && !accountCode) { setLoading(false); return; }
      const response = await authenticatedFetch(`/api/admin/gl/reports?${params}`, { cache: "no-store" });
      const payload = await response.json() as Payload;
      if (!response.ok) throw new Error(payload.error || "The report could not be loaded");
      setData(payload);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "The report could not be loaded"); }
    finally { setLoading(false); }
  }, [accountCode, fromDate, toDate, view]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const ready = data?.ready;
  const openLedger = (code: string) => { setAccountCode(code); setView("ledger"); };
  const tabs: Array<[View, string]> = [["home", "Overview"], ["trial_balance", "Trial balance"], ["profit_loss", "Profit and loss"], ["balance_sheet", "Balance sheet"], ["ledger", "Ledger"]];
  const stateOf = (key: "trialBalance" | "profitAndLoss" | "balanceSheet") => ready?.reports[key];

  const draftNote = <div className={`${styles.notice} ${styles.noticeInfo}`}>Draft, not for filing. Your accountant must check these before you use them.{ready?.mode === "legacy" ? " Accounting is switched off, so this only shows entries that are already in the ledger." : ""}</div>;
  const dates = <div className={styles.formGrid}>
    {(view === "profit_loss" || view === "ledger") && <label className={styles.field}><span>From</span><input max={toDate} onChange={(event) => setFromDate(event.target.value)} type="date" value={fromDate} /></label>}
    <label className={styles.field}><span>{view === "profit_loss" || view === "ledger" ? "To" : "As at"}</span><input min={view === "profit_loss" || view === "ledger" ? fromDate : undefined} onChange={(event) => setToDate(event.target.value)} type="date" value={toDate} /></label>
  </div>;

  return <div className={styles.stack}>
    <section className={styles.screen}>
      <div className={styles.top}>
        <div><h2>Accounts reports</h2><p>Reports unlock one by one as the checks are met. They only read the ledger and never change it.</p></div>
        <div className={styles.actions}><button className={styles.secondary} onClick={onHome} type="button">Dashboard</button><button className={styles.secondary} disabled={loading} onClick={() => void load()} type="button"><RefreshCw size={15} /> Refresh</button></div>
      </div>
      <div className={styles.tabs} role="group" aria-label="Reports">{tabs.map(([key, label]) => <button aria-pressed={view === key} className={styles.tab} key={key} onClick={() => setView(key)} type="button">{label}{key === "balance_sheet" && stateOf("balanceSheet") === "locked" ? <Lock size={13} /> : null}</button>)}</div>
      {error && <div className={`${styles.notice} ${styles.noticeErr}`} role="alert"><AlertTriangle size={16} /><span>{error}</span></div>}
      {loading && !data && <div className={styles.empty}>Loading…</div>}
    </section>

    {view === "home" && ready && <section className={styles.screen}>
      <h2>Ready for the books?</h2>
      <ul className={styles.checklist}>{ready.checks.map((check) => <li key={check.key}>
        <span className={`${styles.dot} ${check.ok ? styles.dotOk : styles.dotNo}`}>{check.ok ? <CheckCircle2 size={14} /> : "!"}</span>
        <div className={styles.grow}><strong>{check.label}</strong><span className={styles.sub}>{check.detail}</span></div>
        <span className={`${styles.pill} ${check.ok ? styles.green : check.ok === null ? styles.grey : styles.amber}`}>{check.ok ? "Done" : check.ok === null ? "Confirm" : "To do"}</span>
      </li>)}</ul>
      <div className={styles.grid2}>
        <button className={styles.tile} onClick={() => setView("trial_balance")} type="button"><strong>Trial balance</strong><span className={styles.sub}>Every account, debit and credit</span><span className={`${styles.pill} ${stateOf("trialBalance") === "draft" ? styles.amber : styles.grey}`}>{stateOf("trialBalance") === "draft" ? "Draft only" : "Nothing posted yet"}</span></button>
        <button className={styles.tile} onClick={() => setView("profit_loss")} type="button"><strong>Profit and loss</strong><span className={styles.sub}>Income less costs</span><span className={`${styles.pill} ${stateOf("profitAndLoss") === "draft" ? styles.amber : styles.grey}`}>{stateOf("profitAndLoss") === "draft" ? "Draft only" : "Nothing posted yet"}</span></button>
        <button className={styles.tile} onClick={() => setView("balance_sheet")} type="button"><strong>Balance sheet</strong><span className={styles.sub}>What you own and owe</span><span className={`${styles.pill} ${stateOf("balanceSheet") === "draft" ? styles.amber : styles.grey}`}>{stateOf("balanceSheet") === "draft" ? "Draft only" : "Locked"}</span></button>
        <button className={styles.tile} onClick={() => setView("ledger")} type="button"><strong>Ledger</strong><span className={styles.sub}>Every entry behind a number</span><span className={`${styles.pill} ${styles.green}`}>Open</span></button>
      </div>
    </section>}

    {view === "trial_balance" && data?.trialBalance && <section className={styles.screen}>
      <div className={styles.top}><div><h2>Trial balance</h2><p>Each account&rsquo;s balance as at {data.trialBalance.asOf}.</p></div><button className={styles.secondary} onClick={() => download(`trial-balance-${data.trialBalance!.asOf}.csv`, [["Code", "Account", "Debit", "Credit"], ...data.trialBalance!.rows.map((row) => [row.code, row.name, rupees(row.debitPaise), rupees(row.creditPaise)]), ["", "Total", rupees(data.trialBalance!.totalDebitPaise), rupees(data.trialBalance!.totalCreditPaise)]])} type="button"><Download size={15} /> Download</button></div>
      {draftNote}{dates}
      {data.trialBalance.rows.length === 0 ? <div className={styles.empty}><strong>Nothing posted yet</strong>This fills in once entries are posted to the ledger.</div> : <>
        <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Account</th><th>Debit</th><th>Credit</th></tr></thead><tbody>
          {data.trialBalance.rows.map((row) => <tr key={row.code}><td><button className={styles.linkBtn} onClick={() => openLedger(row.code)} type="button">{row.code} · {row.name}</button></td><td>{row.debitPaise ? inr(row.debitPaise) : ""}</td><td>{row.creditPaise ? inr(row.creditPaise) : ""}</td></tr>)}
          <tr><td><strong>Total</strong></td><td><strong>{inr(data.trialBalance.totalDebitPaise)}</strong></td><td><strong>{inr(data.trialBalance.totalCreditPaise)}</strong></td></tr>
        </tbody></table></div>
        <div className={`${styles.notice} ${data.trialBalance.balanced ? styles.noticeOk : styles.noticeErr}`}>{data.trialBalance.balanced ? <><CheckCircle2 size={16} /><span>Debits and credits match.</span></> : <><AlertTriangle size={16} /><span>Debits and credits do not match. They differ by {inr(Math.abs(data.trialBalance.differencePaise))}. The balance sheet stays locked until they match. Tap an account to see its entries.</span></>}</div>
      </>}
    </section>}

    {view === "profit_loss" && data?.profitAndLoss && <section className={styles.screen}>
      <div className={styles.top}><div><h2>Profit and loss</h2><p>{fromDate} to {toDate}</p></div><button className={styles.secondary} onClick={() => download(`profit-and-loss-${fromDate}-to-${toDate}.csv`, [["Section", "Code", "Account", "Amount"], ...data.profitAndLoss!.income.map((row) => ["Income", row.code, row.name, rupees(row.amountPaise)]), ...data.profitAndLoss!.costs.map((row) => ["Cost", row.code, row.name, rupees(row.amountPaise)]), ["Profit", "", "", rupees(data.profitAndLoss!.profitPaise)]])} type="button"><Download size={15} /> Download</button></div>
      {draftNote}{dates}
      <div className={styles.metrics}><div className={styles.metric}><span>Income</span><strong>{inr(data.profitAndLoss.totalIncomePaise)}</strong></div><div className={styles.metric}><span>Costs</span><strong>{inr(data.profitAndLoss.totalCostsPaise)}</strong></div><div className={`${styles.metric} ${data.profitAndLoss.profitPaise < 0 ? styles.metricAlert : ""}`}><span>{data.profitAndLoss.profitPaise < 0 ? "Loss" : "Profit"}</span><strong>{inr(data.profitAndLoss.profitPaise)}</strong></div></div>
      {data.profitAndLoss.income.length + data.profitAndLoss.costs.length === 0 ? <div className={styles.empty}><strong>Nothing in these dates</strong>Try a wider range.</div> : <div className={styles.tableWrap}><table className={styles.table}><tbody>
        <tr><th colSpan={2}>Income</th></tr>{data.profitAndLoss.income.map((row) => <tr key={row.code}><td><button className={styles.linkBtn} onClick={() => openLedger(row.code)} type="button">{row.name}</button></td><td>{inr(row.amountPaise)}</td></tr>)}
        <tr><th colSpan={2}>Costs</th></tr>{data.profitAndLoss.costs.map((row) => <tr key={row.code}><td><button className={styles.linkBtn} onClick={() => openLedger(row.code)} type="button">{row.name}</button></td><td>{inr(row.amountPaise)}</td></tr>)}
        <tr><td><strong>{data.profitAndLoss.profitPaise < 0 ? "Loss" : "Profit"} for the period</strong></td><td><strong>{inr(data.profitAndLoss.profitPaise)}</strong></td></tr>
      </tbody></table></div>}
    </section>}

    {view === "balance_sheet" && ready && ready.reports.balanceSheet === "locked" && <section className={styles.screen}>
      <h2><Lock size={16} /> Balance sheet is locked</h2>
      <p className={styles.sub}>It opens when opening balances are entered, accounting is switched on and debits equal credits. Nothing is shown until then, so no figure can mislead.</p>
      <ul className={styles.checklist}>{ready.checks.filter((check) => check.key !== "chart" && check.key !== "periods").map((check) => <li key={check.key}><span className={`${styles.dot} ${check.ok ? styles.dotOk : styles.dotNo}`}>{check.ok ? <CheckCircle2 size={14} /> : "!"}</span><div className={styles.grow}><strong>{check.label}</strong><span className={styles.sub}>{check.detail}</span></div></li>)}</ul>
    </section>}
    {view === "balance_sheet" && data?.balanceSheet && <section className={styles.screen}>
      <div className={styles.top}><div><h2>Balance sheet</h2><p>As at {toDate}</p></div><button className={styles.secondary} onClick={() => download(`balance-sheet-${toDate}.csv`, [["Section", "Code", "Account", "Amount"], ...data.balanceSheet!.owns.map((row) => ["Owns", row.code, row.name, rupees(row.amountPaise)]), ...data.balanceSheet!.owes.map((row) => ["Owes", row.code, row.name, rupees(row.amountPaise)]), ...data.balanceSheet!.yours.map((row) => ["Yours", row.code, row.name, rupees(row.amountPaise)])])} type="button"><Download size={15} /> Download</button></div>
      {draftNote}{dates}
      <div className={styles.tableWrap}><table className={styles.table}><tbody>
        <tr><th colSpan={2}>What you own</th></tr>{data.balanceSheet.owns.map((row) => <tr key={row.code}><td><button className={styles.linkBtn} onClick={() => openLedger(row.code)} type="button">{row.name}</button></td><td>{inr(row.amountPaise)}</td></tr>)}<tr><td><strong>Total</strong></td><td><strong>{inr(data.balanceSheet.totalOwnsPaise)}</strong></td></tr>
        <tr><th colSpan={2}>What you owe</th></tr>{data.balanceSheet.owes.map((row) => <tr key={row.code}><td><button className={styles.linkBtn} onClick={() => openLedger(row.code)} type="button">{row.name}</button></td><td>{inr(row.amountPaise)}</td></tr>)}<tr><td><strong>Total</strong></td><td><strong>{inr(data.balanceSheet.totalOwesPaise)}</strong></td></tr>
        <tr><th colSpan={2}>What is yours</th></tr>{data.balanceSheet.yours.map((row) => <tr key={row.code || row.name}><td>{row.code ? <button className={styles.linkBtn} onClick={() => openLedger(row.code)} type="button">{row.name}</button> : row.name}</td><td>{inr(row.amountPaise)}</td></tr>)}<tr><td><strong>Total</strong></td><td><strong>{inr(data.balanceSheet.totalYoursPaise)}</strong></td></tr>
      </tbody></table></div>
      <div className={`${styles.notice} ${data.balanceSheet.balanced ? styles.noticeOk : styles.noticeErr}`}>{data.balanceSheet.balanced ? <><CheckCircle2 size={16} /><span>What you own equals what you owe plus what is yours.</span></> : <><AlertTriangle size={16} /><span>The two sides differ by {inr(Math.abs(data.balanceSheet.differencePaise))}.</span></>}</div>
    </section>}

    {view === "ledger" && <section className={styles.screen}>
      <div className={styles.top}><div><h2>Ledger</h2><p>Every entry behind one account&rsquo;s number.</p></div>{data?.ledger && <button className={styles.secondary} onClick={() => download(`ledger-${data.ledger!.account.code}-${fromDate}-to-${toDate}.csv`, [["Date", "Entry", "What", "Source", "Debit", "Credit", "Balance"], ...data.ledger!.entries.map((entry) => [entry.entryDate, entry.journalNumber, entry.narration, entry.source, rupees(entry.debitPaise), rupees(entry.creditPaise), rupees(entry.balancePaise)])])} type="button"><Download size={15} /> Download</button>}</div>
      <label className={styles.field}><span>Account</span><select onChange={(event) => setAccountCode(event.target.value)} value={accountCode}><option value="">Choose an account</option>{ready?.accounts.map((account) => <option key={account.code} value={account.code}>{account.code} · {account.name}</option>)}</select></label>
      {dates}
      {!accountCode && <div className={styles.empty}><strong>Choose an account</strong>Or tap an account in any report.</div>}
      {accountCode && data?.ledger && data.ledger.account.code === accountCode && <>
        <div className={styles.metrics}><div className={styles.metric}><span>Before {fromDate}</span><strong>{inr(data.ledger.openingPaise)}</strong></div><div className={styles.metric}><span>At {toDate}</span><strong>{inr(data.ledger.closingPaise)}</strong></div></div>
        <ul className={styles.list}>{data.ledger.entries.map((entry, index) => <li className={styles.todo} key={`${entry.journalNumber}-${index}`}>
          <div className={styles.grow}><strong>{entry.narration}</strong><span className={styles.sub}>{entry.entryDate} · {entry.journalNumber}{entry.source ? ` · from ${entry.source}` : ""}{entry.status === "reversed" ? " · later reversed" : ""}</span>{entry.memo && <span className={styles.sub}>{entry.memo}</span>}</div>
          <span className={`${styles.pill} ${entry.debitPaise ? styles.blue : styles.grey}`}>{entry.debitPaise ? `Debit ${inr(entry.debitPaise)}` : `Credit ${inr(entry.creditPaise)}`}</span><span className={styles.sub}>Balance {inr(entry.balancePaise)}</span>
        </li>)}{data.ledger.entries.length === 0 && <li className={styles.empty}>No entries in these dates.</li>}</ul>
        {data.ledger.truncated && <div className={`${styles.notice} ${styles.noticeInfo}`}>Showing the first 500 entries. Narrow the dates to see the rest.</div>}
      </>}
    </section>}
  </div>;
}

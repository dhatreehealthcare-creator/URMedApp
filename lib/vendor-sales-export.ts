/** CSV and PDF files for the vendor sales reports. They format rows from lib/vendor-sales-report.ts; they never recalculate. */
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { reportCsv } from "./admin-reporting.ts";
import { indiaDateTime } from "./india-time.ts";
import type { loadOfflineSales, loadOnlineSales, loadSalesOverview } from "./vendor-sales-report.ts";

export type ExportTable = { heading: string; columns: string[]; rows: Array<Array<string | number>> };
export type ExportDocument = { title: string; meta: Array<[string, string]>; tables: ExportTable[] };

const rupees = (paise: number) => (paise / 100).toFixed(2);
const label = (value: string) => value.replaceAll("_", " ").replace(/^./, (c) => c.toUpperCase());

export function overviewTables(data: Awaited<ReturnType<typeof loadSalesOverview>>): ExportTable[] {
  const t = data.totals;
  return [
    { heading: "Summary", columns: ["Measure", "Value"], rows: [
      ["Total sales (INR)", rupees(t.totalPaise)], ["Offline sales (INR)", rupees(t.offlinePaise)], ["Online sales (INR)", rupees(t.onlinePaise)],
      ["Gross sales (INR)", rupees(t.grossPaise)], ["Returns (INR)", rupees(t.returnedPaise)],
      ["Total orders", t.orders], ["Items sold", t.items], ["Unique customers", t.customers],
    ] },
    { heading: "Sales trend", columns: ["From", "To", "Offline (INR)", "Online (INR)"], rows: data.trend.points.map((p) => [p.from, p.to, rupees(p.offlinePaise), rupees(p.onlinePaise)]) },
    { heading: "Sales by category (share of sales amount)", columns: ["Category", "Amount (INR)", "Share %"], rows: data.categories.map((c) => [c.name, rupees(c.amountPaise), c.percent]) },
    { heading: "Top sold medicines", columns: ["Medicine", "Trade name", "Manufacturer", "Quantity", "Amount (INR)"], rows: data.topMedicines.map((m) => [m.name, m.tradeName, m.manufacturer, m.quantity, rupees(m.amountPaise)]) },
  ];
}

export function offlineTables(data: Awaited<ReturnType<typeof loadOfflineSales>>): ExportTable[] {
  const s = data.summary;
  return [
    { heading: "Offline sales", columns: ["Sale number", "Customer", "Date and time (IST)", "Items", "Quantity", "Subtotal", "Discount", "GST", "Grand total", "Returned", "Payment", "Status"],
      rows: data.rows.map((r) => [r.number, r.customer, indiaDateTime(r.soldAt), r.items, r.quantity, rupees(r.grossPaise), rupees(r.discountPaise), rupees(r.taxPaise), rupees(r.totalPaise), rupees(r.returnedPaise), r.payment.toUpperCase(), label(r.status)]) },
    { heading: "Totals", columns: ["Sales", "Subtotal (INR)", "Discount (INR)", "GST (INR)", "Grand total (INR)", "Returned (INR)"],
      rows: [[s.count, rupees(s.grossPaise), rupees(s.discountPaise), rupees(s.taxPaise), rupees(s.totalPaise), rupees(s.returnedPaise)]] },
  ];
}

export function onlineTables(data: Awaited<ReturnType<typeof loadOnlineSales>>): ExportTable[] {
  const s = data.summary;
  return [
    { heading: "Online orders", columns: ["Order number", "Customer", "Date and time (IST)", "Items", "Quantity", "Order amount", "Payment status", "Order status"],
      rows: data.rows.map((r) => [r.number, r.customer, indiaDateTime(r.orderedAt), r.items, r.quantity, rupees(r.totalPaise), label(r.paymentStatus), label(r.orderStatus)]) },
    { heading: "Totals", columns: ["Orders", "Order value (INR)", "Completed sales", "Completed value (INR)", "Cancelled"],
      rows: [[s.count, rupees(s.totalPaise), s.completedCount, rupees(s.completedPaise), s.cancelledCount]] },
  ];
}

export function salesCsv(doc: ExportDocument) {
  const rows: unknown[][] = [...doc.meta];
  for (const table of doc.tables) rows.push([], [table.heading], table.columns, ...table.rows);
  // A byte-order mark so Excel reads the file as UTF-8.
  return `﻿${reportCsv([doc.title], rows)}`;
}

/** The standard PDF fonts cover Latin text only; other characters are shown as "?". */
const printable = (value: string | number) => String(value).replace(/₹/g, "Rs.").replace(/[–—]/g, "-").replace(/[^\x20-\x7E\xA0-\xFF]/g, "?");

export async function salesPdf(doc: ExportDocument): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const [width, height, margin] = [842, 595, 32];
  let page = pdf.addPage([width, height]);
  let y = height - margin;
  const room = (needed: number) => {
    if (y - needed >= margin) return false;
    page = pdf.addPage([width, height]);
    y = height - margin;
    return true;
  };
  const line = (text: string, x: number, size: number, font = regular) => page.drawText(printable(text), { x, y, size, font, color: rgb(0.06, 0.16, 0.26) });
  line(doc.title, margin, 16, bold); y -= 20;
  for (const [key, value] of doc.meta) { line(`${key}: ${value}`, margin, 9); y -= 13; }
  for (const table of doc.tables) {
    const column = (width - margin * 2) / table.columns.length;
    const fit = (value: string | number, font: typeof regular) => {
      let text = printable(value);
      while (text.length > 1 && font.widthOfTextAtSize(text, 8) > column - 6) text = text.slice(0, -1);
      return text;
    };
    const row = (cells: Array<string | number>, font: typeof regular) => {
      cells.forEach((cell, index) => line(fit(cell, font), margin + index * column, 8, font));
      y -= 12;
    };
    y -= 10; room(48); line(table.heading, margin, 11, bold); y -= 16;
    row(table.columns, bold);
    for (const cells of table.rows) {
      if (room(12)) row(table.columns, bold);
      row(cells, regular);
    }
    if (!table.rows.length) { line("No records for this period.", margin, 8); y -= 12; }
  }
  return pdf.save();
}

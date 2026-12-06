import type { DbClient, DbTransaction } from "../db/client.ts";
import { normalizeCatalogQuery } from "./customer-catalog.ts";
import { matchCatalogMedicinesForVendor } from "./medicine-matching.ts";

export type OcrDb = D1Database | DbClient | DbTransaction;
export type PurchaseDocumentType = "purchase_order" | "supplier_invoice";

export type ParsedPurchaseOrderLine = {
  lineNumber: number;
  rawText: string;
  itemName: string;
  composition: string;
  strength: string;
  dosageForm: string;
  packSize: string;
  batchNumber: string;
  expiryDate: string;
  orderedPackCount: number;
  unitsPerPack: number;
  totalUnits: number;
  packLabel: string;
  purchasePriceRupees: string;
  mrpRupees: string;
  gstPercent: number;
  discountRupees: string;
  taxRupees: string;
  lineTotalRupees: string;
  confidence: "high" | "medium" | "low";
  warnings: string[];
  missingFields: string[];
};

export type ParsedPurchaseOrderResult = {
  documentType: PurchaseDocumentType;
  supplierName: string;
  supplierGstin: string;
  purchaseOrderNumber: string;
  poDate: string;
  invoiceNumber: string;
  invoiceDate: string;
  branchHint: string;
  subtotalRupees: string;
  taxRupees: string;
  grandTotalRupees: string;
  pageCount: number;
  warnings: string[];
  rawTextPreview: string;
  lines: ParsedPurchaseOrderLine[];
};

export type CatalogMatchSuggestion = {
  productId: number;
  legacyId: number;
  name: string;
  genericName: string;
  composition: string;
  manufacturer: string;
  dosageForm: string;
  routeOfAdministration: string;
  releaseType: string;
  packDescription: string;
  unitsPerPack: number;
  referenceMrpPaise: number | null;
  referenceSalePricePaise: number | null;
  matchScore: number;
  matchConfidence: "exact" | "fuzzy";
};

function isPgQueryable(db: OcrDb): db is DbClient | DbTransaction {
  return Boolean(db && typeof db === "object" && "engine" in db && db.engine === "postgres");
}

function normalizeIsoDate(raw: string): string {
  const cleaned = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(cleaned)) return cleaned;
  const dmy = cleaned.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  if (dmy) {
    return `${dmy[3]}-${dmy[2].padStart(2, "0")}-${dmy[1].padStart(2, "0")}`;
  }
  const my = cleaned.match(/^(\d{1,2})[/.-](\d{2,4})$/);
  if (my) {
    const year = my[2].length === 2 ? `20${my[2]}` : my[2];
    const month = Number(my[1]);
    if (month >= 1 && month <= 12) {
      const lastDay = new Date(Date.UTC(Number(year), month, 0)).getUTCDate();
      return `${year}-${String(month).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`;
    }
  }
  return "";
}

/**
 * Inspects PDF bytes safely inside Cloudflare Workers without paid external engines.
 * Returns extracted text chunks and detected page count.
 */
export function inspectPdfDocumentBytes(bytes: Uint8Array): { text: string; pageCount: number } {
  const raw = new TextDecoder("latin1").decode(bytes);
  const pageMatches = raw.match(/\/Type\s*\/Page\b(?!s)/g);
  const pageCount = Math.max(1, pageMatches ? pageMatches.length : 1);
  const chunks: string[] = [];
  const textLiteralRegex = /\(([^()\\]{2,220})\)\s*(?:Tj|TJ)/g;
  let match: RegExpExecArray | null;
  while ((match = textLiteralRegex.exec(raw)) !== null && chunks.length < 400) {
    const clean = match[1].replace(/[^\x20-\x7e]/g, " ").replace(/\s+/g, " ").trim();
    if (clean) chunks.push(clean);
  }
  const tjArrayRegex = /\[([^\]]{4,400})\]\s*TJ/g;
  while ((match = tjArrayRegex.exec(raw)) !== null && chunks.length < 500) {
    const inner = match[1].match(/\(([^()]*)\)/g) ?? [];
    const combined = inner
      .map((token) => token.slice(1, -1))
      .join("")
      .replace(/[^\x20-\x7e]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (combined) chunks.push(combined);
  }
  return { text: chunks.join("\n").slice(0, 14_000), pageCount };
}

/**
 * Lightweight Worker-safe PDF text stream extractor (< 3 ms on uncompressed text-layer PDFs).
 * Never runs external paid APIs or multi-megabyte WASM engines inside Cloudflare Workers Free.
 */
export function extractTextFromPdfBytes(bytes: Uint8Array): string {
  return inspectPdfDocumentBytes(bytes).text;
}

function detectDosageForm(text: string): string {
  const match = text.match(/\b(tablet|tablets|tab|capsule|capsules|cap|syrup|suspension|injection|inj|ointment|cream|gel|drops|inhaler|powder|sachet)\b/i);
  if (!match) return "";
  const token = match[1].toLowerCase();
  if (token === "tab" || token === "tabs" || token === "tablets") return "Tablet";
  if (token === "cap" || token === "caps" || token === "capsules") return "Capsule";
  if (token === "inj") return "Injection";
  return token.charAt(0).toUpperCase() + token.slice(1);
}

function detectStrength(text: string): string {
  const matches = text.match(/\b\d+(?:\.\d+)?(?:\s*\/\s*\d+(?:\.\d+)?)?\s*(?:mg|mcg|g|ml|iu|%|w\/v)\b/gi);
  if (!matches) return "";
  return [...new Set(matches.map((m) => m.trim()))].join(" + ").slice(0, 60);
}

function parseOptionalRupees(regex: RegExp, text: string): string {
  const m = text.match(regex);
  if (!m) return "";
  const val = Number(m[1].replace(/,/g, ""));
  return Number.isFinite(val) && val >= 0 ? val.toFixed(2) : "";
}

export function parsePurchaseOrderText(
  rawText: string,
  options?: { documentTypeOverride?: PurchaseDocumentType; pageCount?: number },
): ParsedPurchaseOrderResult {
  const warnings: string[] = [];
  const text = String(rawText ?? "").replace(/\r/g, "").slice(0, 20_000);
  const pageCount = Math.max(1, options?.pageCount ?? 1);
  const rawLines = text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

  if (!rawLines.length) {
    return {
      documentType: options?.documentTypeOverride ?? "supplier_invoice",
      supplierName: "",
      supplierGstin: "",
      purchaseOrderNumber: "",
      poDate: "",
      invoiceNumber: "",
      invoiceDate: "",
      branchHint: "",
      subtotalRupees: "",
      taxRupees: "",
      grandTotalRupees: "",
      pageCount,
      warnings: ["No machine-readable text found in document. Enter or verify the purchase details manually before confirming receipt."],
      rawTextPreview: "",
      lines: [],
    };
  }

  const hasPoLabel = /\b(?:purchase\s+order|po\s*(?:no\.?|number|#))\b/i.test(text);
  const hasInvoiceLabel = /\b(?:tax\s+invoice|supplier\s+invoice|invoice\s*(?:no\.?|number|#)|bill\s*(?:no\.?|number|#))\b/i.test(text);
  const documentType: PurchaseDocumentType =
    options?.documentTypeOverride ?? (hasPoLabel && !hasInvoiceLabel ? "purchase_order" : "supplier_invoice");

  let supplierName = "";
  let supplierGstin = "";
  let purchaseOrderNumber = "";
  let poDate = "";
  let invoiceNumber = "";
  let invoiceDate = "";
  let branchHint = "";

  const gstMatch = text.match(/\b(\d{2}[A-Z]{5}\d{4}[A-Z][A-Z0-9]Z[A-Z0-9])\b/);
  if (gstMatch) supplierGstin = gstMatch[1];

  const poNumMatch = text.match(/(?:purchase\s*order|po)\s*(?:no\.?|number|#|:)\s*[:#-]?\s*([A-Z0-9][A-Z0-9/_-]{2,40})/i);
  if (poNumMatch) purchaseOrderNumber = poNumMatch[1].toUpperCase();

  const invMatch = text.match(/(?:invoice|inv|bill)\s*(?:no\.?|number|#|:)\s*[:#-]?\s*([A-Z0-9][A-Z0-9/_-]{2,40})/i);
  if (invMatch) {
    invoiceNumber = invMatch[1].toUpperCase();
  } else if (purchaseOrderNumber) {
    invoiceNumber = purchaseOrderNumber;
  }

  const poDateMatch = text.match(/(?:po\s*date|purchase\s*order\s*date|order\s*date)\s*[:#-]?\s*(\d{4}-\d{2}-\d{2}|\d{1,2}[/.-]\d{1,2}[/.-]\d{4})/i);
  if (poDateMatch) poDate = normalizeIsoDate(poDateMatch[1]);

  const dateMatch = text.match(/(?:invoice\s*date|bill\s*date|date)\s*[:#-]?\s*(\d{4}-\d{2}-\d{2}|\d{1,2}[/.-]\d{1,2}[/.-]\d{4})/i);
  if (dateMatch) {
    invoiceDate = normalizeIsoDate(dateMatch[1]);
  } else if (poDate) {
    invoiceDate = poDate;
  }

  const branchMatch = text.match(/(?:branch|ship\s*to|deliver\s*to|store)\s*[:#-]\s*([^\n]{2,80})/i);
  if (branchMatch) branchHint = branchMatch[1].trim();

  const supMatch = text.match(/(?:supplier|stockist|distributor|vendor|from)\s*[:#-]\s*([^\n]{3,90})/i);
  if (supMatch) {
    supplierName = supMatch[1].trim();
  } else if (rawLines[0] && !/invoice|purchase order|gstin|date|branch/i.test(rawLines[0])) {
    supplierName = rawLines[0].slice(0, 90);
  }

  const subtotalRupees = parseOptionalRupees(/(?:subtotal|taxable\s*(?:value|amount))\s*[:#-]?\s*(?:rs\.?|₹)?\s*([\d,]+(?:\.\d{1,2})?)/i, text);
  const taxRupees = parseOptionalRupees(/(?:total\s*(?:tax|gst)|gst\s*amount|tax\s*amount)\s*[:#-]?\s*(?:rs\.?|₹)?\s*([\d,]+(?:\.\d{1,2})?)/i, text);
  const grandTotalRupees = parseOptionalRupees(/(?:grand\s*total|net\s*(?:payable|total)|total\s*(?:amount|bill))\s*[:#-]?\s*(?:rs\.?|₹)?\s*([\d,]+(?:\.\d{1,2})?)/i, text);

  const parsedLines: ParsedPurchaseOrderLine[] = [];
  for (const line of rawLines) {
    if (/(?:^(?:invoice|inv|po|purchase\s*order)\s*(?:no|date)|gstin|total\s+amount|subtotal|tax\s+summary|grand\s+total|^supplier|^branch|^ship\s*to|^date\b)/i.test(line)) {
      continue;
    }
    const batchMatch = line.match(/(?:batch|lot)\s*[:#-]?\s*([A-Z0-9][A-Z0-9-]{2,24})/i);
    const expMatch = line.match(/(?:exp|expiry)\s*[:#-]?\s*(\d{4}-\d{2}-\d{2}|\d{1,2}[/.-]\d{1,2}[/.-]\d{4}|\d{1,2}[/.-]\d{2,4})/i);
    const packMatch = line.match(/\b(\d{1,4})\s*(?:strips?|boxes?|packs?|bottles?)?\s*[x*×]\s*(\d{1,4})\b/i);
    const singleQtyMatch = line.match(/(?:qty|quantity)\s*[:#-]?\s*(\d{1,5})\b/i);
    const gstLineMatch = line.match(/\b(?:gst\s*[:#-]?\s*)?(5|12|18|28|0)\s*%/i);
    const priceMatch = line.match(/(?:rate|ptr|price)\s*[:#-]?\s*(?:rs\.?|₹)?\s*(\d+(?:\.\d{1,2})?)/i);
    const mrpMatch = line.match(/(?:mrp)\s*[:#-]?\s*(?:rs\.?|₹)?\s*(\d+(?:\.\d{1,2})?)/i);
    const discMatch = line.match(/(?:disc|discount)\s*[:#-]?\s*(?:rs\.?|₹)?\s*(\d+(?:\.\d{1,2})?)/i);
    const compMatch = line.match(/(?:comp|composition|salt)\s*[:#-]\s*([^|;]{3,120})/i);

    const hasLineSignals = Boolean(batchMatch || expMatch || packMatch || singleQtyMatch || priceMatch);
    if (!hasLineSignals) continue;

    const lineWarnings: string[] = [];
    const missingFields: string[] = [];
    const orderedPackCount = packMatch ? Number(packMatch[1]) : 0;
    const unitsPerPack = packMatch ? Number(packMatch[2]) : 1;
    const totalUnits = packMatch
      ? orderedPackCount * unitsPerPack
      : singleQtyMatch
        ? Number(singleQtyMatch[1])
        : 1;
    const batchNumber = batchMatch ? batchMatch[1].toUpperCase() : "";
    const expiryDate = expMatch ? normalizeIsoDate(expMatch[1]) : "";
    if (!batchNumber) {
      lineWarnings.push("Verify batch number");
      missingFields.push("batchNumber");
    }
    if (!expiryDate) {
      lineWarnings.push("Verify expiry date");
      missingFields.push("expiryDate");
    }
    if (!priceMatch) {
      lineWarnings.push("Verify purchase rate");
      missingFields.push("purchasePrice");
    }
    if (!mrpMatch) {
      missingFields.push("mrp");
    }

    const cleanName = line
      .split(/\b(?:batch|lot|exp|expiry|qty|quantity|rate|ptr|price|mrp|gst|disc|discount|comp|composition|salt)\b|\d+\s*(?:strips?|boxes?|packs?|bottles?)?\s*[x*×]/i)[0]
      .replace(/^[\d.)\s-]+/, "")
      .trim()
      .slice(0, 120);
    if (!cleanName || cleanName.length < 2) continue;

    const strength = detectStrength(line);
    const dosageForm = detectDosageForm(line);
    const packLabel = packMatch ? (packMatch[0].toLowerCase().includes("box") ? "box" : packMatch[0].toLowerCase().includes("bottle") ? "bottle" : "strip") : "unit";
    const packSize = packMatch ? `${unitsPerPack} units / ${packLabel}` : "1 unit";
    const purchaseRate = priceMatch ? Number(priceMatch[1]) : 0;
    const discountAmt = discMatch ? Number(discMatch[1]) : 0;
    const gstPercent = gstLineMatch ? Number(gstLineMatch[1]) : 5;
    const taxable = Math.max(0, purchaseRate * totalUnits - discountAmt);
    const taxAmt = taxable * (gstPercent / 100);
    const lineTotal = taxable + taxAmt;

    const confidence: ParsedPurchaseOrderLine["confidence"] =
      batchNumber && expiryDate && (packMatch || singleQtyMatch) && priceMatch
        ? "high"
        : batchNumber || packMatch || priceMatch
          ? "medium"
          : "low";

    parsedLines.push({
      lineNumber: parsedLines.length + 1,
      rawText: line,
      itemName: cleanName,
      composition: compMatch ? compMatch[1].trim() : "",
      strength,
      dosageForm,
      packSize,
      batchNumber,
      expiryDate,
      orderedPackCount,
      unitsPerPack,
      totalUnits,
      packLabel,
      purchasePriceRupees: priceMatch ? purchaseRate.toFixed(2) : "",
      mrpRupees: mrpMatch ? Number(mrpMatch[1]).toFixed(2) : "",
      gstPercent,
      discountRupees: discountAmt.toFixed(2),
      taxRupees: purchaseRate > 0 ? taxAmt.toFixed(2) : "",
      lineTotalRupees: purchaseRate > 0 ? lineTotal.toFixed(2) : "",
      confidence,
      warnings: lineWarnings,
      missingFields,
    });
  }

  if (!invoiceNumber) warnings.push("Invoice/PO number not detected — enter before creating purchase.");
  if (!invoiceDate) warnings.push("Invoice date not detected — verify date.");
  if (!parsedLines.length) warnings.push("No structured line items detected — add or edit product lines below.");

  return {
    documentType,
    supplierName,
    supplierGstin,
    purchaseOrderNumber,
    poDate,
    invoiceNumber,
    invoiceDate,
    branchHint,
    subtotalRupees,
    taxRupees,
    grandTotalRupees,
    pageCount,
    warnings,
    rawTextPreview: text.slice(0, 1200),
    lines: parsedLines,
  };
}

export async function enrichOcrWithCatalogAndSupplierMatches(
  conn: OcrDb,
  vendorId: number,
  parsed: ParsedPurchaseOrderResult,
) {
  let matchedSupplier: { id: number; businessName: string; gstNumber: string } | null = null;
  let matchedBranch: { id: number; name: string; branchCode: string } | null = null;
  let duplicatePurchase: { id: number; purchaseNumber: string; invoiceNumber: string } | null = null;

  if (isPgQueryable(conn)) {
    if (parsed.supplierGstin || parsed.supplierName) {
      const supRes = await conn.query<{ id: number; businessName: string; gstNumber: string }>(
        `SELECT id, business_name AS "businessName", COALESCE(gst_number, '') AS "gstNumber"
         FROM suppliers WHERE vendor_id = $1 AND status = 'active' LIMIT 50`,
        [vendorId],
      );
      const normName = normalizeCatalogQuery(parsed.supplierName);
      matchedSupplier =
        supRes.rows.find((s) => parsed.supplierGstin && s.gstNumber.toUpperCase() === parsed.supplierGstin.toUpperCase()) ??
        supRes.rows.find((s) => normName && normalizeCatalogQuery(s.businessName).includes(normName)) ??
        null;
    }
    if (parsed.branchHint) {
      const brRes = await conn.query<{ id: number; name: string; branchCode: string }>(
        `SELECT id, name, branch_code AS "branchCode" FROM vendor_branches WHERE vendor_id = $1 AND status = 'active' LIMIT 50`,
        [vendorId],
      );
      const normBranch = normalizeCatalogQuery(parsed.branchHint);
      matchedBranch =
        brRes.rows.find(
          (b) => normalizeCatalogQuery(b.name).includes(normBranch) || normalizeCatalogQuery(b.branchCode) === normBranch,
        ) ?? null;
    }
    if (parsed.invoiceNumber) {
      duplicatePurchase = await conn.queryOne<{ id: number; purchaseNumber: string; invoiceNumber: string }>(
        `SELECT id, purchase_number AS "purchaseNumber", invoice_number AS "invoiceNumber"
         FROM purchase_orders WHERE vendor_id = $1 AND LOWER(invoice_number) = LOWER($2) LIMIT 1`,
        [vendorId, parsed.invoiceNumber],
      );
    }
  } else {
    const db = conn as D1Database;
    if (parsed.supplierGstin || parsed.supplierName) {
      const supRes = await db
        .prepare(`SELECT id, business_name AS businessName, COALESCE(gst_number, '') AS gstNumber FROM suppliers WHERE vendor_id = ? AND status = 'active' LIMIT 50`)
        .bind(vendorId)
        .all<{ id: number; businessName: string; gstNumber: string }>();
      const normName = normalizeCatalogQuery(parsed.supplierName);
      matchedSupplier =
        supRes.results.find((s) => parsed.supplierGstin && s.gstNumber.toUpperCase() === parsed.supplierGstin.toUpperCase()) ??
        supRes.results.find((s) => normName && normalizeCatalogQuery(s.businessName).includes(normName)) ??
        null;
    }
    if (parsed.branchHint) {
      const brRes = await db
        .prepare(`SELECT id, name, branch_code AS branchCode FROM vendor_branches WHERE vendor_id = ? AND status = 'active' LIMIT 50`)
        .bind(vendorId)
        .all<{ id: number; name: string; branchCode: string }>();
      const normBranch = normalizeCatalogQuery(parsed.branchHint);
      matchedBranch =
        brRes.results.find(
          (b) => normalizeCatalogQuery(b.name).includes(normBranch) || normalizeCatalogQuery(b.branchCode) === normBranch,
        ) ?? null;
    }
    if (parsed.invoiceNumber) {
      duplicatePurchase = await db
        .prepare(
          `SELECT id, purchase_number AS purchaseNumber, invoice_number AS invoiceNumber
           FROM purchase_orders WHERE vendor_id = ? AND LOWER(invoice_number) = LOWER(?) LIMIT 1`,
        )
        .bind(vendorId, parsed.invoiceNumber)
        .first<{ id: number; purchaseNumber: string; invoiceNumber: string }>();
    }
  }

  const enrichedLines = await Promise.all(
    parsed.lines.map(async (line) => {
      const matchResult = await matchCatalogMedicinesForVendor(conn, {
        query: line.itemName,
        brandName: line.itemName,
        composition: line.composition || undefined,
        strength: line.strength || undefined,
        dosageForm: line.dosageForm || undefined,
        unitsPerPack: line.unitsPerPack > 1 ? line.unitsPerPack : undefined,
        limit: 5,
      });
      const matches: CatalogMatchSuggestion[] = matchResult.candidates.map((cand) => ({
        productId: cand.productId,
        legacyId: cand.legacyId,
        name: cand.name,
        genericName: cand.genericName,
        composition: cand.composition,
        manufacturer: cand.manufacturer,
        dosageForm: cand.dosageForm,
        routeOfAdministration: cand.routeOfAdministration,
        releaseType: cand.releaseType,
        packDescription: cand.packDescription,
        unitsPerPack: cand.unitsPerPack,
        referenceMrpPaise: cand.referenceMrpPaise,
        referenceSalePricePaise: cand.referenceSalePricePaise,
        matchScore: cand.matchScore,
        matchConfidence: cand.matchConfidence === "exact" ? "exact" : "fuzzy",
      }));
      const exactTop = matches[0]?.matchConfidence === "exact" ? matches[0] : null;
      const missingFields = exactTop ? line.missingFields : [...new Set([...line.missingFields, "catalogMatch"])];
      return {
        ...line,
        composition: line.composition || exactTop?.composition || "",
        dosageForm: line.dosageForm || exactTop?.dosageForm || "",
        packSize: line.packSize || exactTop?.packDescription || "",
        missingFields,
        catalogMatches: matches,
        selectedMatch: exactTop,
        requiresConfirmation: !exactTop,
      };
    }),
  );

  const requiresReview = Boolean(
    parsed.warnings.length > 0
      || duplicatePurchase
      || enrichedLines.some((line) => line.requiresConfirmation || line.missingFields.length > 0 || line.confidence !== "high"),
  );

  return {
    ...parsed,
    matchedSupplier,
    matchedBranch,
    requiresReview,
    duplicateWarning: duplicatePurchase
      ? `Invoice ${duplicatePurchase.invoiceNumber} already exists as ${duplicatePurchase.purchaseNumber}`
      : null,
    lines: enrichedLines,
  };
}

import type { DbClient, DbTransaction } from "../db/client.ts";
import { normalizeCatalogQuery } from "./customer-catalog.ts";

export type OcrDb = D1Database | DbClient | DbTransaction;

export type ParsedPurchaseOrderLine = {
  lineNumber: number;
  rawText: string;
  itemName: string;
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
  confidence: "high" | "medium" | "low";
  warnings: string[];
};

export type ParsedPurchaseOrderResult = {
  supplierName: string;
  supplierGstin: string;
  invoiceNumber: string;
  invoiceDate: string;
  warnings: string[];
  rawTextPreview: string;
  lines: ParsedPurchaseOrderLine[];
};

export type CatalogMatchSuggestion = {
  productId: number;
  legacyId: number;
  name: string;
  composition: string;
  manufacturer: string;
  unitsPerPack: number;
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
 * Lightweight Worker-safe PDF text stream extractor (< 3 ms on uncompressed text-layer PDFs).
 * Never runs external paid APIs or multi-megabyte WASM engines inside Cloudflare Workers Free.
 */
export function extractTextFromPdfBytes(bytes: Uint8Array): string {
  const raw = new TextDecoder("latin1").decode(bytes);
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
  return chunks.join("\n").slice(0, 12_000);
}

export function parsePurchaseOrderText(rawText: string): ParsedPurchaseOrderResult {
  const warnings: string[] = [];
  const text = String(rawText ?? "").replace(/\r/g, "").slice(0, 16_000);
  const rawLines = text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

  if (!rawLines.length) {
    return {
      supplierName: "",
      supplierGstin: "",
      invoiceNumber: "",
      invoiceDate: "",
      warnings: ["No machine-readable text found in document. Enter or verify the purchase details manually before confirming receipt."],
      rawTextPreview: "",
      lines: [],
    };
  }

  let supplierName = "";
  let supplierGstin = "";
  let invoiceNumber = "";
  let invoiceDate = "";

  const gstMatch = text.match(/\b(\d{2}[A-Z]{5}\d{4}[A-Z][A-Z0-9]Z[A-Z0-9])\b/);
  if (gstMatch) supplierGstin = gstMatch[1];

  const invMatch = text.match(/(?:invoice|inv|po|bill)\s*(?:no\.?|number|#|:)\s*[:#-]?\s*([A-Z0-9][A-Z0-9/_-]{2,40})/i);
  if (invMatch) invoiceNumber = invMatch[1].toUpperCase();

  const dateMatch = text.match(/(?:invoice\s*date|po\s*date|date)\s*[:#-]?\s*(\d{4}-\d{2}-\d{2}|\d{1,2}[/.-]\d{1,2}[/.-]\d{4})/i);
  if (dateMatch) invoiceDate = normalizeIsoDate(dateMatch[1]);

  const supMatch = text.match(/(?:supplier|stockist|distributor|vendor|from)\s*[:#-]\s*([^\n]{3,90})/i);
  if (supMatch) {
    supplierName = supMatch[1].trim();
  } else if (rawLines[0] && !/invoice|purchase order|gstin|date/i.test(rawLines[0])) {
    supplierName = rawLines[0].slice(0, 90);
  }

  const parsedLines: ParsedPurchaseOrderLine[] = [];
  for (const line of rawLines) {
    if (/(?:invoice|po\s*no|gstin|total\s+amount|subtotal|tax\s+summary|grand\s+total|^supplier|^date)/i.test(line)) {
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

    const hasLineSignals = Boolean(batchMatch || expMatch || packMatch || singleQtyMatch || priceMatch);
    if (!hasLineSignals) continue;

    const lineWarnings: string[] = [];
    const orderedPackCount = packMatch ? Number(packMatch[1]) : 0;
    const unitsPerPack = packMatch ? Number(packMatch[2]) : 1;
    const totalUnits = packMatch
      ? orderedPackCount * unitsPerPack
      : singleQtyMatch
        ? Number(singleQtyMatch[1])
        : 1;
    const batchNumber = batchMatch ? batchMatch[1].toUpperCase() : "";
    const expiryDate = expMatch ? normalizeIsoDate(expMatch[1]) : "";
    if (!batchNumber) lineWarnings.push("Verify batch number");
    if (!expiryDate) lineWarnings.push("Verify expiry date");

    const cleanName = line
      .split(/\b(?:batch|lot|exp|expiry|qty|quantity|rate|ptr|price|mrp|gst|disc|discount)\b|\d+\s*(?:strips?|boxes?|packs?|bottles?)?\s*[x*×]/i)[0]
      .replace(/^[\d.)\s-]+/, "")
      .trim()
      .slice(0, 120);
    if (!cleanName || cleanName.length < 2) continue;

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
      batchNumber,
      expiryDate,
      orderedPackCount,
      unitsPerPack,
      totalUnits,
      packLabel: packMatch ? "pack" : "unit",
      purchasePriceRupees: priceMatch ? Number(priceMatch[1]).toFixed(2) : "",
      mrpRupees: mrpMatch ? Number(mrpMatch[1]).toFixed(2) : "",
      gstPercent: gstLineMatch ? Number(gstLineMatch[1]) : 5,
      discountRupees: discMatch ? Number(discMatch[1]).toFixed(2) : "0.00",
      confidence,
      warnings: lineWarnings,
    });
  }

  if (!invoiceNumber) warnings.push("Invoice/PO number not detected — enter before creating purchase.");
  if (!invoiceDate) warnings.push("Invoice date not detected — verify date.");
  if (!parsedLines.length) warnings.push("No structured line items detected — add or edit product lines below.");

  return {
    supplierName,
    supplierGstin,
    invoiceNumber,
    invoiceDate,
    warnings,
    rawTextPreview: text.slice(0, 1000),
    lines: parsedLines,
  };
}

export async function enrichOcrWithCatalogAndSupplierMatches(
  conn: OcrDb,
  vendorId: number,
  parsed: ParsedPurchaseOrderResult,
) {
  let matchedSupplier: { id: number; businessName: string; gstNumber: string } | null = null;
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
      const normItem = normalizeCatalogQuery(line.itemName);
      const firstToken = normItem.split(" ").find((token) => token.length >= 3) ?? normItem;
      let matches: CatalogMatchSuggestion[] = [];

      if (firstToken) {
        if (isPgQueryable(conn)) {
          const prodRes = await conn.query<{
            id: number;
            legacyId: number;
            name: string;
            normalizedName: string;
            composition: string;
            manufacturer: string;
            unitsPerPack: number;
          }>(
            `SELECT id, legacy_id AS "legacyId", name, normalized_name AS "normalizedName",
                composition, manufacturer, GREATEST(COALESCE(units_per_pack, 1), 1) AS "unitsPerPack"
             FROM products WHERE active = TRUE AND (normalized_name LIKE $1 OR lower(composition) LIKE $1)
             LIMIT 10`,
            [`%${firstToken}%`],
          );
          matches = prodRes.rows
            .map((p) => {
              const exact = p.normalizedName === normItem;
              const prefix = p.normalizedName.startsWith(normItem) || normItem.startsWith(p.normalizedName);
              const score = exact ? 100 : prefix ? 80 : 50;
              return {
                productId: Number(p.id),
                legacyId: Number(p.legacyId),
                name: p.name,
                composition: p.composition,
                manufacturer: p.manufacturer,
                unitsPerPack: Number(p.unitsPerPack),
                matchScore: score,
                matchConfidence: exact ? ("exact" as const) : ("fuzzy" as const),
              };
            })
            .sort((a, b) => b.matchScore - a.matchScore)
            .slice(0, 5);
        } else {
          const db = conn as D1Database;
          const prodRes = await db
            .prepare(
              `SELECT id, legacy_id AS legacyId, name, normalized_name AS normalizedName,
                  composition, manufacturer, CASE WHEN COALESCE(units_per_pack, 1) > 1 THEN units_per_pack ELSE 1 END AS unitsPerPack
               FROM products WHERE active = 1 AND (normalized_name LIKE ? OR lower(composition) LIKE ?)
               LIMIT 10`,
            )
            .bind(`%${firstToken}%`, `%${firstToken}%`)
            .all<{
              id: number;
              legacyId: number;
              name: string;
              normalizedName: string;
              composition: string;
              manufacturer: string;
              unitsPerPack: number;
            }>();
          matches = prodRes.results
            .map((p) => {
              const exact = p.normalizedName === normItem;
              const prefix = p.normalizedName.startsWith(normItem) || normItem.startsWith(p.normalizedName);
              const score = exact ? 100 : prefix ? 80 : 50;
              return {
                productId: Number(p.id),
                legacyId: Number(p.legacyId),
                name: p.name,
                composition: p.composition,
                manufacturer: p.manufacturer,
                unitsPerPack: Number(p.unitsPerPack),
                matchScore: score,
                matchConfidence: exact ? ("exact" as const) : ("fuzzy" as const),
              };
            })
            .sort((a, b) => b.matchScore - a.matchScore)
            .slice(0, 5);
        }
      }

      return {
        ...line,
        catalogMatches: matches,
        selectedMatch: matches[0] ?? null,
      };
    }),
  );

  return {
    ...parsed,
    matchedSupplier,
    duplicateWarning: duplicatePurchase
      ? `Invoice ${duplicatePurchase.invoiceNumber} already exists as ${duplicatePurchase.purchaseNumber}`
      : null,
    lines: enrichedLines,
  };
}

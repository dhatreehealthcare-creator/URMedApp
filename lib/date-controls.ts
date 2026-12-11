const IST_OFFSET_MINUTES = 330;

/**
 * Returns the canonical India Standard Time (Asia/Kolkata, UTC+05:30) business date (YYYY-MM-DD).
 * Never uses server-local timezone.
 */
export function istDateString(now = new Date()): string {
  return new Date(now.valueOf() + IST_OFFSET_MINUTES * 60_000).toISOString().slice(0, 10);
}

/** The inclusive default reporting window, measured in Indian business dates. */
/**
 * Reads a stored timestamp. D1 writes UTC with no zone ("2026-12-03 18:51:13"), which JavaScript would otherwise
 * take as local time; PostgreSQL writes a short offset ("+00").
 */
export function storedInstant(value: string): Date {
  const iso = value.trim().replace(" ", "T");
  if (!iso.includes("T")) return new Date(iso);
  if (/(Z|[+-]\d{2}:?\d{2})$/i.test(iso)) return new Date(iso);
  return new Date(/[+-]\d{2}$/.test(iso) ? `${iso}:00` : `${iso}Z`);
}

export function defaultReportDateRange(now = new Date()) {
  const dateTo = istDateString(now);
  const start = new Date(`${dateTo}T00:00:00.000Z`);
  start.setUTCDate(start.getUTCDate() - 29);
  return { dateFrom: start.toISOString().slice(0, 10), dateTo };
}

export function isStrictIsoDate(value: unknown): value is string {
  const text = String(value ?? "").trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1900 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  return new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10) === text;
}

export function requireIsoDate(value: unknown, label: string, optional = false) {
  const text = String(value ?? "").trim();
  if (optional && !text) return null;
  if (!isStrictIsoDate(text)) throw new Response(`${label} is invalid`, { status: 400 });
  return text;
}

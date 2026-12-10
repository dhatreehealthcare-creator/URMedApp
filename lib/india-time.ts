/**
 * The staging database stores timestamps as UTC without a zone ("2026-12-10 04:29:23"), which a browser
 * would read as local time. PostgreSQL values already carry a zone and are left as they are.
 */
export function parseStoredTime(value: string): Date {
  const text = value.trim().replace(" ", "T");
  if (text.length === 10) return new Date(text); // a plain date is already read as UTC
  const zoned = /(Z|[+-]\d{2}(:?\d{2})?)$/i.test(text.slice(10));
  return new Date(zoned ? text.replace(/([+-]\d{2})$/, "$1:00") : `${text}Z`);
}

/** Date and time in Indian Standard Time, whatever the device is set to. */
export function indiaDateTime(value: string): string {
  const date = parseStoredTime(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" });
}

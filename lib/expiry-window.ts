/**
 * The near-expiry rule: a batch needs attention from three calendar months before it expires
 * (urmed.docx, "Near Expiry reminder – 3 months prior"). Used by the alert generator, the Stock
 * Alerts screen, the reminder popup and the dashboard, so they always agree.
 *
 * A batch is near expiry when:  today <= expiry date <= nearExpiryEnd(today)
 * and expired when:             expiry date < today
 */
export const NEAR_EXPIRY_MONTHS = 3;

/** The same day of the month three months on; the month's last day when that day does not exist. */
export function nearExpiryEnd(today: string, months = NEAR_EXPIRY_MONTHS): string {
  const [year, month, day] = today.split("-").map(Number);
  const lastDay = new Date(Date.UTC(year, month - 1 + months + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month - 1 + months, Math.min(day, lastDay))).toISOString().slice(0, 10);
}

export function daysUntil(today: string, date: string): number {
  return Math.round((Date.parse(`${date.slice(0, 10)}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
}

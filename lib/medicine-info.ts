import type { DbQueryable } from "../db/client.ts";
import type { MedicineDetails } from "./medicine-detail-text.ts";

/**
 * Uses, side effects, dosage and safety text from third-party medicine lists. Nobody at Medby has
 * reviewed them, so they are only ever shown labelled as unreviewed, and only
 * where there is no pharmacist-approved text.
 */
export type ReferenceMedicineInfo = { uses: string[]; sideEffects: string[]; details: MedicineDetails };

/**
 * "Dolo 650mg Tablet (15'S)" -> "dolo 650 tablet". The pack size in the last brackets is dropped,
 * and so is "mg", which one list writes and the other leaves out. Other units are kept.
 */
export function referenceNameKey(name: string) {
  return String(name ?? "")
    .replace(/\((?:[^()]*'s|\s*\d+(?:\.\d+)?\s*(?:ml|gm|g|mg|l)\s*)\)\s*$/i, "")
    .toLowerCase().replace(/(\d)\s*mg\b/g, "$1").replace(/[^a-z0-9]+/g, " ").trim();
}

const list = (json: string): string[] => {
  const value: unknown = JSON.parse(json);
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
};

/** Looks up the first of `names` that matches exactly. A near match could be a different medicine. */
export async function findReferenceMedicineInfo(conn: D1Database | DbQueryable, names: string[]): Promise<ReferenceMedicineInfo | null> {
  const keys = [...new Set(names.map(referenceNameKey).filter(Boolean))];
  const first = async <T>(sql: (placeholder: string) => string): Promise<T | null> => {
    try {
      for (const key of keys) {
        const row = "engine" in conn && conn.engine === "postgres"
          ? await (conn as DbQueryable).queryOne(sql("$1"), [key])
          : await (conn as D1Database).prepare(sql("?")).bind(key).first();
        if (row) return row as T;
      }
    } catch (error) {
      // Optional information must never stop the medicine page from opening.
      console.error("Reference medicine information lookup failed", error);
    }
    return null;
  };
  const lists = await first<{ usesJson: string; sideEffectsJson: string }>((key) => `SELECT p.uses_json AS "usesJson", p.side_effects_json AS "sideEffectsJson"
    FROM medicine_reference_names n JOIN medicine_reference_profiles p ON p.id = n.profile_id WHERE n.name_key = ${key}`);
  const text = await first<{ detailsJson: string }>((key) => `SELECT p.details_json AS "detailsJson"
    FROM medicine_detail_names n JOIN medicine_detail_profiles p ON p.id = n.profile_id WHERE n.name_key = ${key}`);
  if (!lists && !text) return null;
  const details = text ? JSON.parse(text.detailsJson) as MedicineDetails : {};
  // The overdose text is hospital treatment advice written for doctors, so it never leaves the server.
  delete details.overdose;
  return {
    uses: lists ? list(lists.usesJson) : [],
    sideEffects: lists ? list(lists.sideEffectsJson) : [],
    details,
  };
}

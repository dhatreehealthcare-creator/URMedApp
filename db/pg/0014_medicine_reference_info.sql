-- Uses and side effects from a third-party list, not reviewed by a pharmacist.
-- Matches drizzle/0095_medicine_reference_info.sql.
CREATE TABLE IF NOT EXISTS medicine_reference_profiles (
  id INTEGER PRIMARY KEY,
  uses_json TEXT NOT NULL,
  side_effects_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS medicine_reference_names (
  name_key TEXT PRIMARY KEY,
  profile_id INTEGER NOT NULL
);

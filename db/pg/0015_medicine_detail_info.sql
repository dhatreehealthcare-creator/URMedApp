-- Long-text medicine details from a third-party list, not reviewed by a pharmacist.
CREATE TABLE IF NOT EXISTS medicine_detail_profiles (
  id INTEGER PRIMARY KEY,
  details_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS medicine_detail_names (
  name_key TEXT PRIMARY KEY,
  profile_id INTEGER NOT NULL
);

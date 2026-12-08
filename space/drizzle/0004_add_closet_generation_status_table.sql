CREATE TABLE closet_generation_status (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  iso_key TEXT NOT NULL,
  total INTEGER NOT NULL,
  generated INTEGER NOT NULL,
  cached INTEGER NOT NULL,
  failed INTEGER NOT NULL,
  pending_ids TEXT NOT NULL,
  completed_at TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX closet_generation_status_iso_key_unique ON closet_generation_status (iso_key);

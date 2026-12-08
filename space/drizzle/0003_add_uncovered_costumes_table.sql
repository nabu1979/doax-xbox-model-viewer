CREATE TABLE uncovered_costumes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  costume_id INTEGER NOT NULL,
  wearer_key TEXT NOT NULL,
  wearer_name TEXT NOT NULL,
  iso_key TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX uncovered_costumes_iso_costume_unique ON uncovered_costumes (iso_key, costume_id);

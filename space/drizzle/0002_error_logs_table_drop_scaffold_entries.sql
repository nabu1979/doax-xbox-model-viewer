DROP TABLE IF EXISTS entries;
--> statement-breakpoint
CREATE TABLE error_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  occurred_at TEXT NOT NULL,
  title TEXT NOT NULL,
  character TEXT NOT NULL,
  stage TEXT NOT NULL,
  message TEXT NOT NULL,
  stack TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

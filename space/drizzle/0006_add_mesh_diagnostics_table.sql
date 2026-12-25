CREATE TABLE `mesh_diagnostics` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`stem` text NOT NULL,
	`title` text NOT NULL,
	`character` text NOT NULL,
	`report` text NOT NULL,
	`created_at` integer NOT NULL
);

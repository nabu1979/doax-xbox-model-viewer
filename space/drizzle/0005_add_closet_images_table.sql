CREATE TABLE `closet_images` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`iso_key` text NOT NULL,
	`costume_id` integer NOT NULL,
	`blob_key` text NOT NULL,
	`byte_size` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `closet_images_iso_costume_unique` ON `closet_images` (`iso_key`,`costume_id`);

CREATE TABLE `model_textures` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`stem` text NOT NULL,
	`tex_index` integer NOT NULL,
	`width` integer NOT NULL,
	`height` integer NOT NULL,
	`blob_key` text NOT NULL,
	`byte_size` integer NOT NULL,
	`image_base64` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `model_textures_stem_tex_unique` ON `model_textures` (`stem`,`tex_index`);

// Drizzle schema for this space.
//
// Four tables:
// - error_logs: the viewer's error log. Each row is one failure recorded
//   by the client (append-only; rows are never updated). `occurredAt` is
//   the ISO timestamp the client captured at the moment of failure;
//   `createdAt` is when the server stored the row.
// - uncovered_costumes: the DOAX costume numbers that Ayane cannot wear
//   (the ones the closet used to show as number-only tiles). The client
//   reports the full set it discovers per ISO, with one character who
//   CAN wear each costume; the rows are upserted per (isoKey, costumeId)
//   so Muse can read the list back through listUncoveredCostumes and
//   see exactly which costumes those are. The closet now also renders
//   an image for each of them from the wearer's session, framed on
//   Ayane's 207 basis, and shares it across every character like the
//   rest of the rack.
// - closet_generation_status: one row per ISO recording the closet
//   rack-image generation pass's progress — total targets, how many
//   were newly generated, how many were reused from the on-device
//   cache, how many failed, which costume numbers are still
//   ungenerated, and when the pass completed (null while it is still
//   running). The client upserts this row during the pass (not only
//   at the end), so Muse can read back through
//   listClosetGenerationStatus whether generation has finished.
// - closet_images: one row per generated closet rack image kept as
//   a space asset (the image bytes themselves live in ctx.blobs
//   under `blobKey`). The user explicitly permitted (2026-12-07)
//   keeping the images the viewer generates on the device as
//   space-side assets instead of only in the device's local cache,
//   so the set survives cache clears / device changes and is
//   shared: the client checks this store before generating, reuses
//   what is already kept, uploads each newly generated image, and
//   backfills images it holds only locally. Muse reads the kept
//   set back through listClosetImages.

import { integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const errorLogs = sqliteTable("error_logs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  occurredAt: text("occurred_at").notNull(),
  title: text("title").notNull(),
  character: text("character").notNull(),
  stage: text("stage").notNull(),
  message: text("message").notNull(),
  stack: text("stack").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const uncoveredCostumes = sqliteTable(
  "uncovered_costumes",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    costumeId: integer("costume_id").notNull(),
    wearerKey: text("wearer_key").notNull(),
    wearerName: text("wearer_name").notNull(),
    isoKey: text("iso_key").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("uncovered_costumes_iso_costume_unique").on(
      table.isoKey,
      table.costumeId,
    ),
  ],
);

export const closetImages = sqliteTable(
  "closet_images",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    isoKey: text("iso_key").notNull(),
    costumeId: integer("costume_id").notNull(),
    blobKey: text("blob_key").notNull(),
    byteSize: integer("byte_size").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("closet_images_iso_costume_unique").on(
      table.isoKey,
      table.costumeId,
    ),
  ],
);

export const closetGenerationStatus = sqliteTable(
  "closet_generation_status",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    isoKey: text("iso_key").notNull(),
    total: integer("total").notNull(),
    generated: integer("generated").notNull(),
    cached: integer("cached").notNull(),
    failed: integer("failed").notNull(),
    pendingIds: text("pending_ids").notNull(),
    completedAt: text("completed_at"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("closet_generation_status_iso_key_unique").on(table.isoKey),
  ],
);

// Actions for DOAX Viewer.
//
// The viewer itself runs entirely on the client (the ISO is read from the
// device and never uploaded). The server side holds two things:
// - the error log: the client appends one row per failure; the log can
//   be read back in full — from the viewer's own エラーログ dialog, or
//   by the user's agent through listErrorLogs — and cleared from the
//   dialog.
// - the uncovered-costume list: the DOAX costume numbers Ayane cannot
//   wear (formerly number-only tiles in the closet). The client reports
//   the set it discovers per ISO through reportUncoveredCostumes, and
//   the user's agent reads it back through listUncoveredCostumes, so
//   the number-only costumes are visible to Muse in plain form.
// - the mesh diagnostics: the runtime lined-pair census reports
//   what it measured on the device's real ISO data (per object /
//   subset / texture: pair tallies, normal-vs-facing statistics,
//   marked repairs, and whether they fired at bake), one formatted
//   text report per costume session, readable through
//   listMeshDiagnostics — the evidence base for fixing defects
//   like bas05's belly band without guessing.
// - the closet rack images themselves, kept as space assets in blob
//   storage (saveClosetImage / listClosetImages): with the user's
//   explicit permission (2026-12-07), generated images are kept
//   space-side instead of only in the device's local cache, so the
//   client reuses them without regenerating and only ever generates
//   the ones still missing.
// - the model textures: the real texture images reported by the
//   client with the user's explicit approval (2026-12-25) —
//   ein06's obj 4 textures (tex21–tex40) when ein06 is opened,
//   and ALL of ein00's textures when ein00 is opened
//   (reportModelTextures), kept as space assets plus base64 in
//   the row, and read back through listModelTextures /
//   getModelTexture so the texture behind a defect (ein06's
//   jacket-front white rectangular faces, ein00's purple
//   lining-like sheet) can be identified from the actual
//   image. clearModelTextures removes them.

import { defineAction, z, type ActionsModule } from "@hatch/space-sdk";
import { and, asc, count, eq, lt } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import * as schema from "./schema";

// Storage bound: keep at most this many rows, deleting the oldest first.
const MAX_ROWS = 1000;

const logEntry = z.object({
  id: z.number(),
  occurredAt: z.string(),
  title: z.string(),
  character: z.string(),
  stage: z.string(),
  message: z.string(),
  stack: z.string(),
});

function formatLogText(
  rows: Array<z.infer<typeof logEntry>>,
): string {
  if (!rows.length) return "エラーログはありません。";
  return rows
    .map(
      (en, i) =>
        "----- " +
        (i + 1) +
        "件目 -----\n" +
        "時刻: " +
        en.occurredAt +
        "\n" +
        "タイトル: " +
        en.title +
        "\n" +
        "キャラクター: " +
        en.character +
        "\n" +
        "処理段階: " +
        en.stage +
        "\n" +
        "エラー: " +
        en.message +
        "\n" +
        "スタックトレース:\n" +
        (en.stack || "（なし）"),
    )
    .join("\n\n");
}

export const Actions = {
  appendErrorLog: defineAction({
    description:
      "Appends one error entry (time, title, character, stage, message, stack trace) to the DOAX Viewer error log stored on the server. Append-only; existing entries are never overwritten.",
    request: z.object({
      occurredAt: z.string().min(1).max(64),
      title: z.string().max(200),
      character: z.string().max(200),
      stage: z.string().max(200),
      message: z.string().max(4000),
      stack: z.string().max(20000),
    }),
    response: z.object({ id: z.number(), total: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const result = await db
        .insert(schema.errorLogs)
        .values({
          occurredAt: args.occurredAt,
          title: args.title,
          character: args.character,
          stage: args.stage,
          message: args.message,
          stack: args.stack,
        })
        .returning({ id: schema.errorLogs.id });
      const inserted = result[0];
      if (!inserted) {
        throw new Error("appendErrorLog: insert returned no rows");
      }
      let totalRows = await db
        .select({ value: count() })
        .from(schema.errorLogs);
      let total = totalRows[0]?.value ?? 0;
      if (total > MAX_ROWS) {
        // Bound storage: drop everything older than the newest MAX_ROWS.
        const boundary = await db
          .select({ id: schema.errorLogs.id })
          .from(schema.errorLogs)
          .orderBy(asc(schema.errorLogs.id))
          .limit(1)
          .offset(total - MAX_ROWS);
        const boundaryId = boundary[0]?.id;
        if (boundaryId != null) {
          await db
            .delete(schema.errorLogs)
            .where(lt(schema.errorLogs.id, boundaryId));
          // Recount after pruning so the returned total matches the
          // stored state (previously it reported the pre-delete count).
          totalRows = await db
            .select({ value: count() })
            .from(schema.errorLogs);
          total = totalRows[0]?.value ?? 0;
        }
      }
      ctx.invalidateQueries();
      return { id: inserted.id, total };
    },
  }),

  listErrorLogs: defineAction({
    description:
      "Returns the DOAX Viewer error log stored on the server: the most recent entries in chronological order, plus the whole log formatted as plain text ready to read or paste.",
    request: z.object({
      limit: z.number().int().positive().max(1000).default(200),
    }),
    response: z.object({
      total: z.number(),
      entries: z.array(logEntry),
      text: z.string(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const totalRows = await db
        .select({ value: count() })
        .from(schema.errorLogs);
      const total = totalRows[0]?.value ?? 0;
      const rows = await db
        .select()
        .from(schema.errorLogs)
        .orderBy(asc(schema.errorLogs.id))
        .limit(args.limit)
        .offset(Math.max(0, total - args.limit));
      const entries = rows.map((row) => ({
        id: row.id,
        occurredAt: row.occurredAt,
        title: row.title,
        character: row.character,
        stage: row.stage,
        message: row.message,
        stack: row.stack,
      }));
      return { total, entries, text: formatLogText(entries) };
    },
  }),

  reportUncoveredCostumes: defineAction({
    description:
      "Records the DOAX costume numbers that Ayane cannot wear (the closet's formerly number-only costumes) in the server-side storage, one row per costume per ISO, with a character who can wear each. Upserts by (isoKey, costumeId): re-reporting the same set updates the wearer instead of duplicating rows. The client calls this once per ISO after it has compared every character's wardrobe against Ayane's.",
    request: z.object({
      isoKey: z.string().min(1).max(500),
      items: z
        .array(
          z.object({
            costumeId: z.number().int().positive().max(100000),
            wearerKey: z.string().min(1).max(64),
            wearerName: z.string().min(1).max(64),
          }),
        )
        .max(1000),
    }),
    response: z.object({ recorded: z.number(), total: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const now = new Date();
      // One batched upsert per item instead of a SELECT + INSERT/UPDATE
      // round-trip each (the old N+1 loop): the unique index on
      // (isoKey, costumeId) drives the conflict target, and the whole
      // set lands in a single batch.
      if (args.items.length) {
        const statements: BatchItem<"sqlite">[] = args.items.map((item) =>
          db
            .insert(schema.uncoveredCostumes)
            .values({
              costumeId: item.costumeId,
              wearerKey: item.wearerKey,
              wearerName: item.wearerName,
              isoKey: args.isoKey,
              createdAt: now,
              updatedAt: now,
            })
            .onConflictDoUpdate({
              target: [
                schema.uncoveredCostumes.isoKey,
                schema.uncoveredCostumes.costumeId,
              ],
              set: {
                wearerKey: item.wearerKey,
                wearerName: item.wearerName,
                updatedAt: now,
              },
            }),
        );
        const [first, ...rest] = statements;
        if (first) await db.batch([first, ...rest]);
      }
      const totalRows = await db
        .select({ value: count() })
        .from(schema.uncoveredCostumes)
        .where(eq(schema.uncoveredCostumes.isoKey, args.isoKey));
      const total = totalRows[0]?.value ?? 0;
      ctx.invalidateQueries();
      return { recorded: args.items.length, total };
    },
  }),

  listUncoveredCostumes: defineAction({
    description:
      "Returns the DOAX costume numbers that Ayane cannot wear, as recorded by reportUncoveredCostumes: each costume's number and one character who can wear it, in number order, plus the whole list formatted as plain text. This is the shared, Muse-readable form of the closet's formerly number-only costumes.",
    request: z.object({
      isoKey: z.string().max(500).optional(),
      limit: z.number().int().positive().max(1000).default(1000),
    }),
    response: z.object({
      total: z.number(),
      items: z.array(
        z.object({
          costumeId: z.number(),
          wearerKey: z.string(),
          wearerName: z.string(),
          isoKey: z.string(),
        }),
      ),
      text: z.string(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const base = db.select().from(schema.uncoveredCostumes);
      const rows = args.isoKey
        ? await base
            .where(eq(schema.uncoveredCostumes.isoKey, args.isoKey))
            .orderBy(asc(schema.uncoveredCostumes.costumeId))
            .limit(args.limit)
        : await base
            .orderBy(
              asc(schema.uncoveredCostumes.isoKey),
              asc(schema.uncoveredCostumes.costumeId),
            )
            .limit(args.limit);
      const items = rows.map((row) => ({
        costumeId: row.costumeId,
        wearerKey: row.wearerKey,
        wearerName: row.wearerName,
        isoKey: row.isoKey,
      }));
      const text = items.length
        ? items
            .map(
              (it) =>
                "衣装 " +
                it.costumeId +
                "（着用可能: " +
                it.wearerName +
                " / " +
                it.wearerKey +
                "）",
            )
            .join("\n")
        : "あやねが着られない衣装は記録されていません。";
      return { total: items.length, items, text };
    },
  }),

  reportClosetGenerationStatus: defineAction({
    description:
      "Records the DOAX closet rack-image generation pass's progress for one ISO in server-side storage: total targets, newly generated count, cache-reused count, failed count, the still-ungenerated costume numbers, and the completion time (null while running). Upserts by isoKey; the client calls this during the pass as well as at completion, so the stored row always reflects the latest progress Muse can read back.",
    request: z.object({
      isoKey: z.string().min(1).max(500),
      total: z.number().int().min(0).max(100000),
      generated: z.number().int().min(0).max(100000),
      cached: z.number().int().min(0).max(100000),
      failed: z.number().int().min(0).max(100000),
      pendingIds: z.array(z.number().int().min(0).max(100000)).max(5000),
      completedAt: z.string().max(64).nullable().optional(),
    }),
    response: z.object({ recorded: z.literal(true), total: z.number() }),
    async handler(ctx, args): Promise<{ recorded: true; total: number }> {
      const db = ctx.db<typeof schema>();
      const now = new Date();
      const pendingJson = JSON.stringify(args.pendingIds);
      const completedAt = args.completedAt ?? null;
      await db
        .insert(schema.closetGenerationStatus)
        .values({
          isoKey: args.isoKey,
          total: args.total,
          generated: args.generated,
          cached: args.cached,
          failed: args.failed,
          pendingIds: pendingJson,
          completedAt,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: schema.closetGenerationStatus.isoKey,
          set: {
            total: args.total,
            generated: args.generated,
            cached: args.cached,
            failed: args.failed,
            pendingIds: pendingJson,
            completedAt,
            updatedAt: now,
          },
        });
      ctx.invalidateQueries();
      return { recorded: true, total: args.total };
    },
  }),

  listClosetGenerationStatus: defineAction({
    description:
      "Returns the DOAX closet rack-image generation status recorded by reportClosetGenerationStatus: per ISO, the total number of costume images targeted, how many were newly generated, how many were reused from cache, how many failed, the costume numbers still ungenerated, the completion time (null while generation is still running), and the last update time — plus the whole status formatted as plain text. Use this to confirm whether closet image generation has completed.",
    request: z.object({
      isoKey: z.string().max(500).optional(),
    }),
    response: z.object({
      total: z.number(),
      items: z.array(
        z.object({
          isoKey: z.string(),
          total: z.number(),
          generated: z.number(),
          cached: z.number(),
          failed: z.number(),
          pendingIds: z.array(z.number()),
          completedAt: z.string().nullable(),
          updatedAt: z.string(),
        }),
      ),
      text: z.string(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const base = db.select().from(schema.closetGenerationStatus);
      const rows = args.isoKey
        ? await base
            .where(eq(schema.closetGenerationStatus.isoKey, args.isoKey))
            .orderBy(asc(schema.closetGenerationStatus.isoKey))
        : await base.orderBy(asc(schema.closetGenerationStatus.isoKey));
      const items = rows.map((row) => {
        let pendingIds: number[] = [];
        try {
          const parsed: unknown = JSON.parse(row.pendingIds);
          if (Array.isArray(parsed)) {
            pendingIds = parsed.filter(
              (v): v is number => typeof v === "number",
            );
          }
        } catch {
          pendingIds = [];
        }
        return {
          isoKey: row.isoKey,
          total: row.total,
          generated: row.generated,
          cached: row.cached,
          failed: row.failed,
          pendingIds,
          completedAt: row.completedAt,
          updatedAt: row.updatedAt.toISOString(),
        };
      });
      const text = items.length
        ? items
            .map(
              (it) =>
                "ISO: " +
                it.isoKey +
                "\n" +
                "対象総数: " +
                it.total +
                "\n" +
                "生成済み: " +
                it.generated +
                "\n" +
                "キャッシュ済み: " +
                it.cached +
                "\n" +
                "失敗: " +
                it.failed +
                "\n" +
                "未生成: " +
                (it.pendingIds.length
                  ? it.pendingIds.join("、")
                  : "なし") +
                "\n" +
                "完了時刻: " +
                (it.completedAt ?? "未完了（生成中）") +
                "\n" +
                "最終更新: " +
                it.updatedAt,
            )
            .join("\n\n")
        : "衣装画像の生成状態はまだ記録されていません。";
      return { total: items.length, items, text };
    },
  }),

  saveClosetImage: defineAction({
    description:
      "Keeps one generated DOAX closet rack image (PNG) as a space asset in blob storage, keyed by ISO and costume number. Upserts by (isoKey, costumeId): re-saving the same costume replaces its image instead of duplicating it. The client calls this for every image it generates (and backfills images it previously held only in the on-device cache), so the kept set can be reused without regenerating.",
    request: z.object({
      isoKey: z.string().min(1).max(500),
      costumeId: z.number().int().positive().max(100000),
      imageBase64: z.string().min(1).max(8000000),
    }),
    response: z.object({
      recorded: z.boolean(),
      total: z.number(),
      error: z.string().nullable(),
    }),
    async handler(
      ctx,
      args,
    ): Promise<{ recorded: boolean; total: number; error: string | null }> {
      const db = ctx.db<typeof schema>();
      const countForIso = async (): Promise<number> => {
        const totalRows = await db
          .select({ value: count() })
          .from(schema.closetImages)
          .where(eq(schema.closetImages.isoKey, args.isoKey));
        return totalRows[0]?.value ?? 0;
      };
      // Validate the payload before touching storage: a malformed
      // base64 string or a non-PNG payload is a client error reported
      // in the result, never an unhandled 500.
      const cleaned = args.imageBase64.replace(/\s+/g, "");
      if (
        !cleaned ||
        cleaned.length % 4 === 1 ||
        !/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned)
      ) {
        return {
          recorded: false,
          total: await countForIso(),
          error: "画像データ（Base64）が不正です。",
        };
      }
      let bytes: Uint8Array;
      try {
        const binary = atob(cleaned);
        bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
          bytes[i] = binary.charCodeAt(i);
        }
      } catch {
        return {
          recorded: false,
          total: await countForIso(),
          error: "画像データ（Base64）をデコードできませんでした。",
        };
      }
      const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
      if (
        bytes.length < PNG_MAGIC.length ||
        !PNG_MAGIC.every((b, i) => bytes[i] === b)
      ) {
        return {
          recorded: false,
          total: await countForIso(),
          error: "画像データがPNG形式ではありません。",
        };
      }
      // Blob path: an existing row keeps its stored key, so images
      // kept under the legacy 32-bit FNV-1a path stay readable. New
      // rows use the first 32 hex chars of the ISO key's SHA-256,
      // which removes the old hash's collision risk.
      const existing = await db
        .select({
          id: schema.closetImages.id,
          blobKey: schema.closetImages.blobKey,
        })
        .from(schema.closetImages)
        .where(
          and(
            eq(schema.closetImages.isoKey, args.isoKey),
            eq(schema.closetImages.costumeId, args.costumeId),
          ),
        )
        .limit(1);
      let blobKey = existing[0]?.blobKey;
      if (!blobKey) {
        let digestHex: string | null = null;
        try {
          const digest = await crypto.subtle.digest(
            "SHA-256",
            new TextEncoder().encode(args.isoKey),
          );
          digestHex = Array.from(new Uint8Array(digest))
            .map((b) => b.toString(16).padStart(2, "0"))
            .join("")
            .slice(0, 32);
        } catch {
          digestHex = null;
        }
        if (!digestHex) {
          let h = 0x811c9dc5;
          for (let i = 0; i < args.isoKey.length; i++) {
            h ^= args.isoKey.charCodeAt(i);
            h = Math.imul(h, 0x01000193);
          }
          digestHex = (h >>> 0).toString(16).padStart(8, "0");
        }
        blobKey =
          "closet-images/" + digestHex + "/" + args.costumeId + ".png";
      }
      await ctx.blobs.put(blobKey, bytes, { contentType: "image/png" });
      const now = new Date();
      await db
        .insert(schema.closetImages)
        .values({
          isoKey: args.isoKey,
          costumeId: args.costumeId,
          blobKey,
          byteSize: bytes.length,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [schema.closetImages.isoKey, schema.closetImages.costumeId],
          set: { blobKey, byteSize: bytes.length, updatedAt: now },
        });
      const total = await countForIso();
      // Deliberately no ctx.invalidateQueries() here: this action fires
      // once per image during bulk generation/backfill (300+ calls),
      // and invalidating every query each time was pure overhead — no
      // client query displays the kept set live.
      return { recorded: true, total, error: null };
    },
  }),

  listClosetImages: defineAction({
    description:
      "Returns the DOAX closet rack images kept as space assets: per costume, its number, a fetchable URL of the kept PNG, its byte size, and when it was stored — plus the whole list formatted as plain text. Use this to confirm which costumes' images are already kept (and therefore never need regenerating) and which are still missing.",
    request: z.object({
      isoKey: z.string().max(500).optional(),
      limit: z.number().int().positive().max(1000).default(1000),
    }),
    response: z.object({
      total: z.number(),
      items: z.array(
        z.object({
          costumeId: z.number(),
          isoKey: z.string(),
          url: z.string(),
          byteSize: z.number(),
          updatedAt: z.string(),
        }),
      ),
      text: z.string(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const base = db.select().from(schema.closetImages);
      const rows = args.isoKey
        ? await base
            .where(eq(schema.closetImages.isoKey, args.isoKey))
            .orderBy(asc(schema.closetImages.costumeId))
            .limit(args.limit)
        : await base
            .orderBy(
              asc(schema.closetImages.isoKey),
              asc(schema.closetImages.costumeId),
            )
            .limit(args.limit);
      // Resolve blob URLs with bounded concurrency instead of firing
      // up to 1,000 getUrl calls at once.
      const URL_CONCURRENCY = 16;
      const items: Array<{
        costumeId: number;
        isoKey: string;
        url: string;
        byteSize: number;
        updatedAt: string;
      }> = [];
      for (let i = 0; i < rows.length; i += URL_CONCURRENCY) {
        const chunk = rows.slice(i, i + URL_CONCURRENCY);
        const resolved = await Promise.all(
          chunk.map(async (row) => ({
            costumeId: row.costumeId,
            isoKey: row.isoKey,
            url: await ctx.blobs.getUrl(row.blobKey),
            byteSize: row.byteSize,
            updatedAt: row.updatedAt.toISOString(),
          })),
        );
        items.push(...resolved);
      }
      const text = items.length
        ? items
            .map(
              (it) =>
                "衣装 " +
                it.costumeId +
                "（" +
                it.byteSize +
                " バイト / " +
                it.updatedAt +
                "）",
            )
            .join("\n")
        : "保持されている衣装画像はまだありません。";
      return { total: items.length, items, text };
    },
  }),

  reportMeshDiagnostic: defineAction({
    description:
      "Records one runtime lined-pair census diagnostic report from the DOAX Viewer client: for a DOA2U costume with no hand-table entry, the per-object / per-subset measurements the census made on the device's real ISO data (base textures, coincident-pair tallies, normal-vs-facing statistics, which repairs were marked) and whether those repairs actually fired at bake time, as one formatted plain-text report. Append-only; Muse reads the reports back through listMeshDiagnostics to see what the detection actually saw (e.g. for bas05's belly band) before choosing a fix.",
    request: z.object({
      stem: z.string().min(1).max(64),
      title: z.string().max(200),
      character: z.string().max(200),
      report: z.string().min(1).max(120000),
    }),
    response: z.object({ id: z.number(), total: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const result = await db
        .insert(schema.meshDiagnostics)
        .values({
          stem: args.stem,
          title: args.title,
          character: args.character,
          report: args.report,
        })
        .returning({ id: schema.meshDiagnostics.id });
      const inserted = result[0];
      if (!inserted) {
        throw new Error("reportMeshDiagnostic: insert returned no rows");
      }
      let totalRows = await db
        .select({ value: count() })
        .from(schema.meshDiagnostics);
      let total = totalRows[0]?.value ?? 0;
      if (total > MAX_ROWS) {
        const boundary = await db
          .select({ id: schema.meshDiagnostics.id })
          .from(schema.meshDiagnostics)
          .orderBy(asc(schema.meshDiagnostics.id))
          .limit(1)
          .offset(total - MAX_ROWS);
        const boundaryId = boundary[0]?.id;
        if (boundaryId != null) {
          await db
            .delete(schema.meshDiagnostics)
            .where(lt(schema.meshDiagnostics.id, boundaryId));
          totalRows = await db
            .select({ value: count() })
            .from(schema.meshDiagnostics);
          total = totalRows[0]?.value ?? 0;
        }
      }
      ctx.invalidateQueries();
      return { id: inserted.id, total };
    },
  }),

  listMeshDiagnostics: defineAction({
    description:
      "Returns the DOAX Viewer mesh diagnostic reports recorded by reportMeshDiagnostic: the most recent census reports (optionally filtered to one model stem), each with its stem, title, character, recording time and full plain-text report, plus all of them formatted as one text. Use this to read what the runtime detection actually measured on the device's ISO for a costume (e.g. bas05) — which object/subset/texture a suspect part is, whether a coincident pair was detected, the normal-vs-geometric-facing statistics, and whether each repair fired.",
    request: z.object({
      stem: z.string().max(64).optional(),
      limit: z.number().int().positive().max(200).default(20),
    }),
    response: z.object({
      total: z.number(),
      entries: z.array(
        z.object({
          id: z.number(),
          stem: z.string(),
          title: z.string(),
          character: z.string(),
          report: z.string(),
          recordedAt: z.string(),
        }),
      ),
      text: z.string(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const base = db.select().from(schema.meshDiagnostics);
      const all = args.stem
        ? await base
            .where(eq(schema.meshDiagnostics.stem, args.stem))
            .orderBy(asc(schema.meshDiagnostics.id))
        : await base.orderBy(asc(schema.meshDiagnostics.id));
      const total = all.length;
      const rows = all.slice(Math.max(0, total - args.limit));
      const entries = rows.map((row) => ({
        id: row.id,
        stem: row.stem,
        title: row.title,
        character: row.character,
        report: row.report,
        recordedAt: row.createdAt.toISOString(),
      }));
      const text = entries.length
        ? entries
            .map(
              (en, i) =>
                "----- " +
                (i + 1) +
                "件目 -----\n" +
                "記録時刻: " +
                en.recordedAt +
                "\n" +
                "stem: " +
                en.stem +
                "\n" +
                "タイトル: " +
                en.title +
                "\n" +
                "キャラクター: " +
                en.character +
                "\n\n" +
                en.report,
            )
            .join("\n\n")
        : "メッシュ診断レポートはまだ記録されていません。";
      return { total, entries, text };
    },
  }),

  clearMeshDiagnostics: defineAction({
    description:
      "Deletes every mesh diagnostic report stored on the server and returns how many were removed.",
    request: z.object({}),
    response: z.object({ deleted: z.number() }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const totalRows = await db
        .select({ value: count() })
        .from(schema.meshDiagnostics);
      const total = totalRows[0]?.value ?? 0;
      if (total > 0) {
        await db.delete(schema.meshDiagnostics);
      }
      ctx.invalidateQueries();
      return { deleted: total };
    },
  }),

  reportModelTextures: defineAction({
    description:
      "Records real texture images reported by the DOAX Viewer client for one model stem (ein06: the textures DOA2U Ein costume 06's obj 4 uses, tex21-tex40; ein00: all of DOA2U Ein costume 00's textures), one PNG per texture number, kept as space assets in blob storage and also base64 in the row so getModelTexture can return the image data. Upserts by (stem, texIndex): re-reporting the same texture replaces its image instead of duplicating it.",
    request: z.object({
      stem: z.string().min(1).max(64),
      items: z
        .array(
          z.object({
            texIndex: z.number().int().min(0).max(100000),
            width: z.number().int().positive().max(8192),
            height: z.number().int().positive().max(8192),
            imageBase64: z.string().min(1).max(12000000),
          }),
        )
        .min(1)
        .max(64),
    }),
    response: z.object({
      recorded: z.number(),
      total: z.number(),
      errors: z.array(z.string()),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
      const safeStem = args.stem.replace(/[^A-Za-z0-9_-]/g, "_");
      const errors: string[] = [];
      let recorded = 0;
      for (const item of args.items) {
        const cleaned = item.imageBase64.replace(/\s+/g, "");
        if (
          !cleaned ||
          cleaned.length % 4 === 1 ||
          !/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned)
        ) {
          errors.push(
            "tex" + item.texIndex + ": 画像データ（Base64）が不正です。",
          );
          continue;
        }
        let bytes: Uint8Array;
        try {
          const binary = atob(cleaned);
          bytes = new Uint8Array(binary.length);
          for (let i = 0; i < binary.length; i++) {
            bytes[i] = binary.charCodeAt(i);
          }
        } catch {
          errors.push(
            "tex" +
              item.texIndex +
              ": 画像データ（Base64）をデコードできませんでした。",
          );
          continue;
        }
        if (
          bytes.length < PNG_MAGIC.length ||
          !PNG_MAGIC.every((b, i) => bytes[i] === b)
        ) {
          errors.push(
            "tex" + item.texIndex + ": 画像データがPNG形式ではありません。",
          );
          continue;
        }
        const blobKey =
          "model-textures/" + safeStem + "/" + item.texIndex + ".png";
        await ctx.blobs.put(blobKey, bytes, { contentType: "image/png" });
        const now = new Date();
        await db
          .insert(schema.modelTextures)
          .values({
            stem: args.stem,
            texIndex: item.texIndex,
            width: item.width,
            height: item.height,
            blobKey,
            byteSize: bytes.length,
            imageBase64: cleaned,
            createdAt: now,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: [schema.modelTextures.stem, schema.modelTextures.texIndex],
            set: {
              width: item.width,
              height: item.height,
              blobKey,
              byteSize: bytes.length,
              imageBase64: cleaned,
              updatedAt: now,
            },
          });
        recorded++;
      }
      const totalRows = await db
        .select({ value: count() })
        .from(schema.modelTextures)
        .where(eq(schema.modelTextures.stem, args.stem));
      const total = totalRows[0]?.value ?? 0;
      if (recorded > 0) ctx.invalidateQueries();
      return { recorded, total, errors };
    },
  }),

  listModelTextures: defineAction({
    description:
      "Returns the model texture images kept as space assets (ein06's obj 4 textures tex21-tex40, and all of ein00's textures): per texture, its stem, texture number, pixel size, a fetchable URL of the kept PNG, its byte size and when it was stored — plus the whole list formatted as plain text. Use this to confirm which textures have been reported from the device.",
    request: z.object({
      stem: z.string().max(64).optional(),
      limit: z.number().int().positive().max(1000).default(1000),
    }),
    response: z.object({
      total: z.number(),
      items: z.array(
        z.object({
          stem: z.string(),
          texIndex: z.number(),
          width: z.number(),
          height: z.number(),
          url: z.string(),
          byteSize: z.number(),
          updatedAt: z.string(),
        }),
      ),
      text: z.string(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const base = db.select().from(schema.modelTextures);
      const rows = args.stem
        ? await base
            .where(eq(schema.modelTextures.stem, args.stem))
            .orderBy(asc(schema.modelTextures.texIndex))
            .limit(args.limit)
        : await base
            .orderBy(
              asc(schema.modelTextures.stem),
              asc(schema.modelTextures.texIndex),
            )
            .limit(args.limit);
      const items: Array<{
        stem: string;
        texIndex: number;
        width: number;
        height: number;
        url: string;
        byteSize: number;
        updatedAt: string;
      }> = [];
      for (const row of rows) {
        items.push({
          stem: row.stem,
          texIndex: row.texIndex,
          width: row.width,
          height: row.height,
          url: await ctx.blobs.getUrl(row.blobKey),
          byteSize: row.byteSize,
          updatedAt: row.updatedAt.toISOString(),
        });
      }
      const text = items.length
        ? items
            .map(
              (it) =>
                it.stem +
                " tex" +
                it.texIndex +
                "（" +
                it.width +
                "x" +
                it.height +
                " / " +
                it.byteSize +
                " バイト / " +
                it.updatedAt +
                "）",
            )
            .join("\n")
        : "保持されているモデルテクスチャはまだありません。";
      return { total: items.length, items, text };
    },
  }),

  getModelTexture: defineAction({
    description:
      "Returns one kept model texture image by stem and texture number: its pixel size, byte size, storage time and the PNG image data itself as base64 (empty string and found=false when that texture has not been reported). Use this to actually look at a reported texture — e.g. ein06 tex27 or tex32, or whichever ein00 texture turns out purple — and identify what part of the costume it paints.",
    request: z.object({
      stem: z.string().min(1).max(64),
      texIndex: z.number().int().min(0).max(100000),
    }),
    response: z.object({
      found: z.boolean(),
      stem: z.string(),
      texIndex: z.number(),
      width: z.number(),
      height: z.number(),
      byteSize: z.number(),
      updatedAt: z.string(),
      imageBase64: z.string(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.modelTextures)
        .where(
          and(
            eq(schema.modelTextures.stem, args.stem),
            eq(schema.modelTextures.texIndex, args.texIndex),
          ),
        )
        .limit(1);
      const row = rows[0];
      if (!row) {
        return {
          found: false,
          stem: args.stem,
          texIndex: args.texIndex,
          width: 0,
          height: 0,
          byteSize: 0,
          updatedAt: "",
          imageBase64: "",
        };
      }
      return {
        found: true,
        stem: row.stem,
        texIndex: row.texIndex,
        width: row.width,
        height: row.height,
        byteSize: row.byteSize,
        updatedAt: row.updatedAt.toISOString(),
        imageBase64: row.imageBase64,
      };
    },
  }),

  clearModelTextures: defineAction({
    description:
      "Deletes the kept model texture images (for one stem when stem is given, otherwise all of them), including their blob-storage PNGs, and returns how many were removed.",
    request: z.object({
      stem: z.string().max(64).optional(),
    }),
    response: z.object({ deleted: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const base = db.select().from(schema.modelTextures);
      const rows = args.stem
        ? await base.where(eq(schema.modelTextures.stem, args.stem))
        : await base;
      for (const row of rows) {
        try {
          await ctx.blobs.delete(row.blobKey);
        } catch {
          // A missing blob must not block clearing the rows.
        }
      }
      if (rows.length > 0) {
        if (args.stem) {
          await db
            .delete(schema.modelTextures)
            .where(eq(schema.modelTextures.stem, args.stem));
        } else {
          await db.delete(schema.modelTextures);
        }
      }
      ctx.invalidateQueries();
      return { deleted: rows.length };
    },
  }),

  clearErrorLogs: defineAction({
    description:
      "Deletes every entry in the DOAX Viewer error log stored on the server and returns how many entries were removed.",
    request: z.object({}),
    response: z.object({ deleted: z.number() }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const totalRows = await db
        .select({ value: count() })
        .from(schema.errorLogs);
      const total = totalRows[0]?.value ?? 0;
      if (total > 0) {
        await db.delete(schema.errorLogs);
      }
      ctx.invalidateQueries();
      return { deleted: total };
    },
  }),
} satisfies ActionsModule;

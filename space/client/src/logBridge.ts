// Bridge between the legacy viewer scripts (plain JS, loaded by App.tsx)
// and this space's server actions. The legacy viewer talks to
// `window.__DOAX_SERVER_LOG__`; every method here is safe to call and
// never throws into the viewer: append/clear swallow failures so a lost
// send can never break loading or rendering, and list falls back to an
// empty history. The bridge also carries the closet's uncovered-costume
// report (reportUncovered): the costume numbers Ayane cannot wear,
// recorded server-side so Muse can read them back. It also carries
// the closet rack images kept as space assets (listClosetImages /
// saveClosetImage): with the user's permission the generated images
// live server-side, so the viewer reuses them instead of
// regenerating, and uploads each newly generated one. It also
// carries the model-texture report (reportModelTexture):
// the real images of the textures ein06's obj 4 uses, sent when
// ein06 is opened with the user's approval (2026-12-25), and
// the real images of all of ein00's textures, sent when ein00
// is opened at the user's request (2026-12-25), so they can be
// read back through the space's actions.

import { api } from "./api";

export interface ServerLogEntry {
  time: string;
  title: string;
  char: string;
  stage: string;
  message: string;
  stack: string;
}

export interface UncoveredCostumeItem {
  costumeId: number;
  wearerKey: string;
  wearerName: string;
}

export interface ClosetImageItem {
  costumeId: number;
  url: string;
}

export interface MeshDiagnosticEntry {
  stem: string;
  title: string;
  char: string;
  report: string;
  time: string;
}

export interface ModelTextureEntry {
  stem: string;
  texIndex: number;
  width: number;
  height: number;
  blob: Blob;
}

export interface ClosetGenerationStatusInput {
  isoKey: string;
  total: number;
  generated: number;
  cached: number;
  failed: number;
  pendingIds: number[];
  completedAt: string | null;
}

interface ServerLogBridge {
  append(entry: ServerLogEntry): Promise<void>;
  list(): Promise<ServerLogEntry[]>;
  clear(): Promise<void>;
  reportUncovered(isoKey: string, items: UncoveredCostumeItem[]): Promise<void>;
  reportGenerationStatus(status: ClosetGenerationStatusInput): Promise<void>;
  reportMeshDiagnostic(entry: MeshDiagnosticEntry): Promise<void>;
  listMeshDiagnostics(): Promise<MeshDiagnosticEntry[]>;
  clearMeshDiagnostics(): Promise<void>;
  reportModelTexture(entry: ModelTextureEntry): Promise<void>;
  listClosetImages(isoKey: string): Promise<ClosetImageItem[]>;
  saveClosetImage(isoKey: string, costumeId: number, blob: Blob): Promise<boolean>;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const comma = result.indexOf(",");
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(reader.error ?? new Error("blob read failed"));
    reader.readAsDataURL(blob);
  });
}

declare global {
  interface Window {
    __DOAX_SERVER_LOG__?: ServerLogBridge;
  }
}

export function installServerLogBridge(): void {
  if (window.__DOAX_SERVER_LOG__) return;
  window.__DOAX_SERVER_LOG__ = {
    async append(entry) {
      try {
        await api.appendErrorLog({
          occurredAt: entry.time,
          title: entry.title,
          character: entry.char,
          stage: entry.stage,
          message: entry.message,
          stack: entry.stack,
        });
      } catch {
        // Contract: never throw into the viewer.
      }
    },
    async list() {
      try {
        const res = await api.listErrorLogs({ limit: 200 });
        return res.entries.map((en) => ({
          time: en.occurredAt,
          title: en.title,
          char: en.character,
          stage: en.stage,
          message: en.message,
          stack: en.stack,
        }));
      } catch {
        return [];
      }
    },
    async clear() {
      try {
        await api.clearErrorLogs({});
      } catch {
        // Contract: never throw into the viewer.
      }
    },
    async reportUncovered(isoKey, items) {
      try {
        if (!isoKey || !items.length) return;
        await api.reportUncoveredCostumes({ isoKey, items });
      } catch {
        // Contract: never throw into the viewer.
      }
    },
    async listClosetImages(isoKey) {
      try {
        if (!isoKey) return [];
        const res = await api.listClosetImages({ isoKey, limit: 1000 });
        return res.items.map((it) => ({ costumeId: it.costumeId, url: it.url }));
      } catch {
        return [];
      }
    },
    async saveClosetImage(isoKey, costumeId, blob) {
      try {
        if (!isoKey || !blob) return false;
        const imageBase64 = await blobToBase64(blob);
        if (!imageBase64) return false;
        const res = await api.saveClosetImage({ isoKey, costumeId, imageBase64 });
        return res.recorded === true;
      } catch {
        // Contract: never throw into the viewer; failure is reported
        // as false so the caller can clear its "kept" mark and let a
        // later pass retry the upload.
        return false;
      }
    },
    async reportMeshDiagnostic(entry) {
      try {
        if (!entry.stem || !entry.report) return;
        await api.reportMeshDiagnostic({
          stem: entry.stem,
          title: entry.title,
          character: entry.char,
          report: entry.report,
        });
      } catch {
        // Contract: never throw into the viewer.
      }
    },
    async listMeshDiagnostics() {
      try {
        const res = await api.listMeshDiagnostics({ limit: 50 });
        return res.entries.map((en) => ({
          stem: en.stem,
          title: en.title,
          char: en.character,
          report: en.report,
          time: en.recordedAt,
        }));
      } catch {
        return [];
      }
    },
    async clearMeshDiagnostics() {
      try {
        await api.clearMeshDiagnostics({});
      } catch {
        // Contract: never throw into the viewer.
      }
    },
    async reportModelTexture(entry) {
      try {
        if (!entry.stem || !entry.blob) return;
        const imageBase64 = await blobToBase64(entry.blob);
        if (!imageBase64) return;
        await api.reportModelTextures({
          stem: entry.stem,
          items: [
            {
              texIndex: entry.texIndex,
              width: entry.width,
              height: entry.height,
              imageBase64,
            },
          ],
        });
      } catch {
        // Contract: never throw into the viewer.
      }
    },
    async reportGenerationStatus(status) {
      try {
        if (!status.isoKey) return;
        await api.reportClosetGenerationStatus({
          isoKey: status.isoKey,
          total: status.total,
          generated: status.generated,
          cached: status.cached,
          failed: status.failed,
          pendingIds: status.pendingIds,
          completedAt: status.completedAt,
        });
      } catch {
        // Contract: never throw into the viewer.
      }
    },
  };
}

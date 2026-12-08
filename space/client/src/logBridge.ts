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
// regenerating, and uploads each newly generated one.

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

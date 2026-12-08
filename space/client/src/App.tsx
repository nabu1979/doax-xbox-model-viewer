// DOAX Viewer: the viewer itself is the existing implementation, ported
// as-is — its markup is injected verbatim and its plain-JS scripts are
// loaded in the original order (three.js → roster → pipeline → app) once
// the markup is in the DOM. The only behavioral change from the original
// is the error log: it now lives in this space's server-side storage via
// the bridge installed below (see logBridge.ts and legacy/app.js).

import { useEffect, useRef, useState } from "react";
import markupHtml from "./legacy/markup.txt";
import { installServerLogBridge } from "./logBridge";

let legacyBooted = false;
let legacyBootPromise: Promise<void> | null = null;
let bootedHost: HTMLDivElement | null = null;

async function bootLegacy(): Promise<void> {
  if (legacyBooted) return;
  if (legacyBootPromise) return legacyBootPromise;
  legacyBootPromise = (async () => {
    installServerLogBridge();
    // Sequential dynamic imports preserve the original <script> order:
    // each file publishes its globals (THREE, DOAX_ROSTER, DOAXP) before
    // the next one reads them.
    // @ts-ignore -- plain JS asset, no type declarations
    await import("./legacy/three.min.js");
    // @ts-ignore -- plain JS asset, no type declarations
    await import("./legacy/roster.js");
    // @ts-ignore -- plain JS asset, no type declarations
    await import("./legacy/pipeline.js");
    // @ts-ignore -- plain JS asset, no type declarations
    await import("./legacy/app.js");
    legacyBooted = true;
  })();
  try {
    await legacyBootPromise;
  } catch (err) {
    // Allow a retry on remount instead of leaving a dead screen.
    legacyBootPromise = null;
    throw err;
  }
}

export function App() {
  const hostRef = useRef<HTMLDivElement>(null);
  const [bootError, setBootError] = useState<string | null>(null);
  const [retryTick, setRetryTick] = useState(0);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    // The legacy scripts bind to the DOM present at boot time and own
    // persistent RAF loops / listeners with no teardown API. Under
    // StrictMode the effect runs twice on the SAME host, which the
    // guards below make a no-op. After a real unmount/remount the host
    // is a different element: the old scripts cannot be rebound to it,
    // so reload the page to re-initialise cleanly instead of leaving
    // a dead screen with the old WebGL loop running behind it.
    if (legacyBooted && bootedHost && bootedHost !== host) {
      window.location.reload();
      return;
    }
    if (!host.hasChildNodes()) {
      host.innerHTML = markupHtml;
    }
    bootedHost = host;
    let cancelled = false;
    bootLegacy().catch((err: unknown) => {
      if (cancelled) return;
      const message =
        err instanceof Error ? err.message : "ビューアの起動に失敗しました。";
      setBootError(message);
    });
    return () => {
      cancelled = true;
    };
  }, [retryTick]);

  return (
    <>
      <div ref={hostRef} style={{ display: "contents" }} />
      {bootError ? (
        <div
          role="alert"
          style={{
            position: "fixed",
            inset: 0,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: 16,
            padding: 24,
            textAlign: "center",
            background: "var(--bg)",
            color: "var(--text)",
            zIndex: 9999,
          }}
        >
          <p style={{ margin: 0, fontSize: 16, lineHeight: 1.6 }}>
            ビューアの起動に失敗しました。
            <br />
            <span style={{ fontSize: 13, color: "var(--dim)" }}>{bootError}</span>
          </p>
          <button
            type="button"
            onClick={() => {
              setBootError(null);
              setRetryTick((t) => t + 1);
            }}
            style={{
              minHeight: 40,
              padding: "8px 20px",
              borderRadius: 8,
              border: "1px solid var(--border)",
              background: "var(--accent)",
              color: "var(--on-accent)",
              cursor: "pointer",
            }}
          >
            再試行
          </button>
        </div>
      ) : null}
    </>
  );
}

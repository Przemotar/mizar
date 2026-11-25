// B239: xterm.js 5.5's CoreBrowserService creates its ScreenDprMonitor without registering it, so
// `Terminal.dispose()` never disposes the monitor and its `resize` listener on `window` stays for
// the life of the page, holding the closed terminal's services. MEASURED in the gate
// (scripts/perf/churn.mjs): one window `resize` listener and ~60 KB of heap left per closed pane.
// Every Terminal the app makes goes through here; the monitor is reached by xterm's own property
// names, and a version without them just skips that step.

import type { Terminal } from "@xterm/xterm";

interface Disposable {
  dispose(): void;
}
interface XtermInternals {
  _core?: { _coreBrowserService?: { _screenDprMonitor?: Disposable } };
}

/** Dispose a terminal and the DPR monitor xterm leaves behind; never throws. */
export function disposeTerminal(term: Terminal | null | undefined): void {
  if (!term) return;
  const monitor = (term as unknown as XtermInternals)._core?._coreBrowserService?._screenDprMonitor;
  try {
    term.dispose();
  } catch (err) {
    // a terminal that never opened, or one disposed already - kept visible for diagnostics
    console.warn("xterm dispose failed", err);
  }
  try {
    monitor?.dispose();
  } catch {
    /* already gone */
  }
}

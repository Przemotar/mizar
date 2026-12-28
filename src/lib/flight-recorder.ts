// B642 (owner 2026-11-24, his pick: dev + his own copy): the web view's half of the flight recorder
// (src-tauri/src/flight_recorder.rs writes the file). Compiled in only where `__FLIGHT_RECORDER__` is
// true: `vite` in dev, and a build with MIZAR_FLIGHT_RECORDER=1 (his `pnpm build:exe`); a public
// installer's page has none of it (the constant folds and the bundler drops the body).
//
// What it notes, batched to the backend every FLUSH_MS (one IPC call):
// - frames / tasks of the main thread over STALL_MS (Long Animation Frames where the engine has them,
//   long tasks otherwise), with the script that ran longest;
// - IPC calls slower than SLOW_IPC_MS one by one, and every SAMPLE_MS the count per command - read
//   from the engine's own resource timing (each call is a request to Tauri's ipc.localhost /
//   ipc://localhost): MEASURED 2026-11-25, `__TAURI_INTERNALS__.invoke` is read-only and not
//   configurable on the real page, so it is never wrapped (a wrapper threw and the page never started);
// - a pane's open -> ready time (a resume marked), its errors and its close;
// - every SAMPLE_MS the page's JS heap and its element count;
// - the page's own start (how long after navigation it ran).
// Unlike slow-moments.ts (always on, a few lines in the app log), this is the fine-grained record.

import { flightNotes } from "@/lib/tauri";
import { lastWrite } from "@/lib/ipc/sessions";
import { pollWhileVisible } from "@/lib/visible-poll";
import { useHeldLineStore } from "@/stores/heldLineStore";
import { useTabsStore, type Tab } from "@/stores/tabsStore";
import { ipcCommand, paneNotes } from "@/lib/flight-recorder-notes";

export const FLIGHT_RECORDER: boolean = typeof __FLIGHT_RECORDER__ !== "undefined" && __FLIGHT_RECORDER__;

export const FLUSH_MS = 10_000;
export const SAMPLE_MS = 30_000;
export const STALL_MS = 100;
export const SLOW_IPC_MS = 100;
/** A runaway source is cut: what does not fit waits for the next flush or is dropped. */
const MAX_BUFFER = 2000;

type Note = Record<string, unknown> & { k: string };

// I0057: the one IPC timing observer, on while someone listens (the recorder, the profiler's feed)
const ipcListeners = new Set<(cmd: string, ms: number) => void>();
let ipcObserver: PerformanceObserver | null = null;
export function subscribeIpcTimings(listener: (cmd: string, ms: number) => void): () => void {
  if (!ipcObserver) {
    ipcObserver = new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        const cmd = ipcCommand(e.name);
        if (cmd) for (const l of ipcListeners) l(cmd, e.duration);
      }
      performance.clearResourceTimings(); // the engine's buffer holds 250; the listeners have them
    });
    ipcObserver.observe({ type: "resource", buffered: false });
  }
  ipcListeners.add(listener);
  return () => {
    ipcListeners.delete(listener);
    if (ipcListeners.size > 0) return;
    ipcObserver?.disconnect();
    ipcObserver = null;
  };
}

/** Start the probes; returns their stop. Nothing at all where the recorder is not compiled in, and
 *  a probe the engine refuses is left out: the recorder never stops the page from starting. */
export function startFlightRecorder(): () => void {
  if (!FLIGHT_RECORDER) return () => {};
  const buf: Note[] = [];
  const push = (n: Note) => {
    if (buf.length < MAX_BUFFER) buf.push({ ...n, at: new Date().toISOString() });
  };
  const stops: Array<() => void> = [];
  const probe = (name: string, start: () => (() => void) | void) => {
    try {
      const stop = start();
      if (stop) stops.push(stop);
    } catch (e) {
      push({ k: "recorder-probe-off", probe: name, why: String(e).slice(0, 160) });
    }
  };

  // IPC, from the engine's resource timing; the recorder's own batch is not counted
  const counts = new Map<string, number>();
  probe("ipc", () => subscribeIpcTimings((cmd, ms) => {
    if (cmd === "flight_notes") return;
    counts.set(cmd, (counts.get(cmd) ?? 0) + 1);
    if (ms >= SLOW_IPC_MS) push({ k: "ipc-slow", cmd, ms: Math.round(ms) });
  }));

  // stalls: Long Animation Frames (Chromium 123+), else long tasks
  probe("stalls", () => {
    const loaf = PerformanceObserver.supportedEntryTypes?.includes("long-animation-frame");
    const obs = new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (e.duration < STALL_MS) continue;
        const frame = e as unknown as { scripts?: Array<{ duration: number; sourceURL?: string; invoker?: string }>; firstUIEventTimestamp?: number };
        const scripts = frame.scripts ?? [];
        const top = [...scripts].sort((a, b) => b.duration - a.duration)[0];
        // B691.4: a frame that handled his click or key: its end after that input (the profiler's
        // "long frame after input" flag)
        const input = frame.firstUIEventTimestamp ?? 0;
        push({
          k: loaf ? "long-frame" : "long-task",
          ms: Math.round(e.duration),
          ...(top ? { script: `${top.invoker ?? ""} ${(top.sourceURL ?? "").split("/").pop() ?? ""}`.trim(), script_ms: Math.round(top.duration) } : {}),
          ...(input > 0 ? { input_ms: Math.round(e.startTime + e.duration - input) } : {}),
          hidden: document.hidden,
        });
      }
    });
    obs.observe({ type: loaf ? "long-animation-frame" : "longtask", buffered: false });
    return () => obs.disconnect();
  });

  // panes
  probe("panes", () => {
    const panes = new Map<string, { at: number; status: Tab["status"]; resume: boolean }>();
    paneNotes(panes, useTabsStore.getState().tabs, Date.now());
    return useTabsStore.subscribe((st) => paneNotes(panes, st.tabs, Date.now()).forEach(push));
  });

  // B938: words left in Claude Code's input line: how many, and who wrote to the session last (never what)
  probe("held-line", () =>
    useHeldLineStore.subscribe((st, was) => {
      for (const [id, line] of Object.entries(st.bySession)) {
        if (!line || was.bySession[id]) continue;
        const last = lastWrite(id);
        push({ k: "held-line", session: id.slice(0, 8), chars: line.text.length, cut: line.cut, last: last?.who ?? "none", last_ms: last ? Date.now() - last.at : null });
      }
    }));

  // the 30 s sample, and the flush; both rest while the window is hidden (B273) - what happens then
  // waits in the buffer, and the backend's own samples go on
  probe("timers", () => {
    // O0147 (his pick 2026-11-30): the page's JS heap has one reader, the profiler's DevTools sampler in Rust
    // (its 'page-mem' lines: the heap's low point per period); this sample no longer reads it.
    const stopSample = pollWhileVisible(() => {
      const top = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
      const total = [...counts.values()].reduce((a, b) => a + b, 0);
      counts.clear();
      push({
        k: "web",
        elements: document.getElementsByTagName("*").length,
        panes: useTabsStore.getState().tabs.length,
        ipc_total: total,
        ipc_top: Object.fromEntries(top),
        hidden: document.hidden,
      });
    }, SAMPLE_MS);
    const stopFlush = pollWhileVisible(() => {
      if (!buf.length) return;
      void flightNotes(buf.splice(0)).catch(() => {});
    }, FLUSH_MS);
    return () => {
      stopSample();
      stopFlush();
    };
  });

  push({ k: "web-start", ms: Math.round(performance.now()) });
  return () => stops.forEach((x) => x());
}

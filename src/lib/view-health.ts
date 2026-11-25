// B624 (T3 plan K: crash and freeze history; with B609, B506): in every build, not only his copy with
// the flight recorder (B642). The page writes two lines into the view's history (view_history.rs):
// `ready` once (how long the view took to start, its heap) and `stall` after a freeze - a gap of at
// least STALL_NOTICE_MS between the shared clock's ticks while the window was visible, with what it
// was running (the longest long frame inside the gap: its script's invoker and file). A freeze is
// also said once in the window (StallNotice), the backend's main-thread freezes (B506) too. Nothing
// leaves the machine: Report a problem carries the history scrubbed by `scrubViewHistory`
// (view-health-rules.ts, with the freeze rule).

import { onViewStalled, viewHistoryNote } from "@/lib/tauri";
import { subscribeClock } from "@/lib/shared-clock";
import { stallBetween, VIEW_STALL_EVENT, type LongFrame, type ViewStall } from "@/lib/view-health-rules";
import { useTabsStore } from "@/stores/tabsStore";

/** Start the page's half; returns its stop. A part the engine refuses is left out. */
export function startViewHealth(): () => void {
  const stops: Array<() => void> = [];
  const say = (s: ViewStall) => window.dispatchEvent(new CustomEvent<ViewStall>(VIEW_STALL_EVENT, { detail: s }));
  const heapKb = () => {
    const mem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
    return mem ? Math.round(mem.usedJSHeapSize / 1024) : null;
  };
  void viewHistoryNote("ready", { ms: Math.round(performance.now()), heap_kb: heapKb(), panes: useTabsStore.getState().tabs.length }).catch(() => {});

  const frames: LongFrame[] = [];
  try {
    const loaf = PerformanceObserver.supportedEntryTypes?.includes("long-animation-frame");
    const obs = new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (e.duration < 1_000) continue;
        const scripts = (e as unknown as { scripts?: Array<{ duration: number; sourceURL?: string; invoker?: string }> }).scripts ?? [];
        const top = [...scripts].sort((a, b) => b.duration - a.duration)[0];
        const start = performance.timeOrigin + e.startTime;
        const script = top ? `${top.invoker ?? ""} ${(top.sourceURL ?? "").split("/").pop() ?? ""}`.trim() || null : null;
        frames.push({ start, end: start + e.duration, script });
        if (frames.length > 8) frames.shift();
      }
    });
    obs.observe({ type: loaf ? "long-animation-frame" : "longtask", buffered: false });
    stops.push(() => obs.disconnect());
  } catch {
    // no long-frame entries in this engine: a freeze is still measured, its cause unknown
  }

  let visibleSince: number | null = document.hidden ? null : Date.now();
  const onVis = () => {
    visibleSince = document.hidden ? null : Date.now();
  };
  document.addEventListener("visibilitychange", onVis);
  stops.push(() => document.removeEventListener("visibilitychange", onVis));

  let last = Date.now();
  stops.push(
    subscribeClock((now) => {
      const from = last;
      const visible = visibleSince;
      last = now;
      if (!stallBetween(from, now, visible, [])) return;
      // the engine delivers the long frame's entry after the frame: judged again half a second later
      window.setTimeout(() => {
        const s = stallBetween(from, now, visible, frames);
        if (!s) return;
        void viewHistoryNote("stall", { ms: s.ms, doing: s.doing, panes: useTabsStore.getState().tabs.length, heap_kb: heapKb() }).catch(() => {});
        say(s);
      }, 500);
    }),
  );

  // the backend's main thread froze (B506's watcher): already in the history, said here once
  let unlisten: (() => void) | null = null;
  let stopped = false;
  void onViewStalled((p) => say({ ms: p.ms, at: Date.now(), doing: p.doing }))
    .then((u) => (stopped ? u() : (unlisten = u)))
    .catch(() => {});
  stops.push(() => {
    stopped = true;
    unlisten?.();
  });
  return () => stops.forEach((s) => s());
}

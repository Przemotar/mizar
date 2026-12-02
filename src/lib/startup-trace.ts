// B762 (his report 1.12: after a restart the restored panes "loaded, vanished for a moment and loaded
// again"): the gate's mock restore draws clean, so the real start is traced instead. For the first
// seconds after the window opens, every animation frame reads what each pane shows - its starting
// overlay, 'loading history', the restored last screen (B640), the bridge over the list (B749), list
// rows a person can see, or nothing - and the app log gets one line per CHANGE, with the time since
// start. After the window it stops; nothing samples later.

import { listRowsInView } from "@/lib/list-in-view";

/** What a pane shows in one frame. Pure over the pane's element. */
export function paneShows(pane: Element): string {
  const has = (sel: string) => pane.querySelector(sel) !== null;
  const parts: string[] = [];
  if (has("[data-testid='spawning-overlay']")) parts.push("starting");
  if (has("[data-testid='spawning-quiet']")) parts.push("connecting");
  if (has("[data-testid='resume-loading']")) parts.push("loading");
  if (has("[data-testid='transcript-last-screen']")) parts.push("last-screen");
  if (has("[data-testid='transcript-last-screen-bridge']")) parts.push("bridge");
  // B762 (verified 3.12): a drawn row is not a seen one - "list" only with a row in the view
  if (has("[data-testid='virtuoso-item-list'] > [data-index]")) {
    const view = pane.querySelector<HTMLElement>("[data-testid='transcript']");
    parts.push(listRowsInView(pane as HTMLElement, view) ? "list" : "list-hidden");
  }
  return parts.length ? parts.join("+") : "nothing";
}

/** The changes since the last frame: `pane i: before -> now`. Pure. */
export function changesOf(before: readonly string[], now: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < Math.max(before.length, now.length); i++) {
    if (before[i] !== now[i]) out.push(`pane ${i}: ${before[i] ?? "-"} -> ${now[i] ?? "gone"}`);
  }
  return out;
}

/** Trace the first `ms` after start into the app log (one line per frame that changed something). */
export function startStartupTrace(write: (line: string) => void, ms = 12_000): void {
  const t0 = performance.now();
  let last: string[] = [];
  const frame = () => {
    const now = [...document.querySelectorAll(".lc-pane")].map(paneShows);
    const changes = changesOf(last, now);
    if (changes.length) write(`[startup-trace] +${Math.round(performance.now() - t0)} ms: ${changes.join("; ")}`);
    last = now;
    if (performance.now() - t0 < ms) requestAnimationFrame(frame);
    else write(`[startup-trace] done after ${ms} ms (${now.length} pane(s): ${now.join(", ")})`);
  };
  requestAnimationFrame(frame);
}

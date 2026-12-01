// B543 (report 2026-11-19-1016: "when I open the tasks or subagents panel the session view and its
// text jump a few px up and down for a moment"): the gate's mock does not move by a pixel when the
// task list opens or swaps with the subagents panel (state 23-b183-checklist-tick, read after each
// painted frame), and the report's clip has a frame every 140 ms. So the live app records it: for
// 900 ms after a tray toggle, after each painted frame, where the conversation's last row sits
// against the bottom of its view; a line in the app log only when it moved, so the next report
// carries the numbers. Costs one rect read per frame for under a second, on a click only.

import { writeInfoToAppLog } from "@/lib/crash-log";

const TRACE_MS = 900;

/** B543: how long after a tray toggle the view's resize counts as that tray's. */
export const TRAY_RESIZE_MS = 600;
const trayToggledAt = new WeakMap<Element, number>();

/** B543: a tray (the task list, the subagents panel) above the composer opens or closes in this view. */
export function markTrayToggle(view: Element, now: number = performance.now()): void {
  trayToggledAt.set(view, now);
}

/** B543: did a tray toggle in this view just now (its resize is the tray's)? */
export function trayJustToggled(view: Element, now: number = performance.now()): boolean {
  const at = trayToggledAt.get(view);
  return at !== undefined && now - at >= 0 && now - at <= TRAY_RESIZE_MS;
}

/** The frames where a value changed, as `frame:value` (the first frame always). */
export function changes(values: number[]): string[] {
  return values.flatMap((v, i) => (i === 0 || v !== values[i - 1] ? [`${i}:${v}`] : []));
}

export function traceTrayToggle(
  from: Element | null | undefined,
  what: string,
  write: (message: string) => void = writeInfoToAppLog,
): void {
  const view = from?.closest("[data-pane-tab]")?.querySelector<HTMLElement>("[data-testid='transcript']");
  // B543: the view's coming resize is a tray's, not the composer's - it keeps the top (transcript-scroll)
  if (view) markTrayToggle(view);
  if (!view || typeof MessageChannel === "undefined" || typeof requestAnimationFrame === "undefined") return;
  const offsets: number[] = [];
  const tops: number[] = [];
  const heights: number[] = [];
  const t0 = performance.now();
  const ch = new MessageChannel();
  // a message posted from a frame's rAF runs after that frame painted: a read inside rAF would see
  // the layout before the frame's ResizeObserver pin (B401's false jumps)
  ch.port1.onmessage = () => {
    const rows = view.querySelectorAll<HTMLElement>("[data-index]");
    const last = rows[rows.length - 1];
    const box = view.getBoundingClientRect();
    if (last) offsets.push(Math.round(last.getBoundingClientRect().bottom - box.bottom));
    tops.push(Math.round(view.scrollTop));
    heights.push(Math.round(box.height));
    if (performance.now() - t0 < TRACE_MS) {
      requestAnimationFrame(() => ch.port2.postMessage(0));
      return;
    }
    ch.port1.close();
    // the view shrinking or growing once is the toggle itself; the last row leaving its place is the jump
    if (new Set(offsets).size > 1) {
      write(
        `B543 tray toggle (${what}): last row vs view bottom ${changes(offsets).join(" ")} · scrollTop ${changes(tops).join(" ")} · view height ${changes(heights).join(" ")} over ${offsets.length} painted frames`,
      );
    }
  };
  requestAnimationFrame(() => ch.port2.postMessage(0));
}

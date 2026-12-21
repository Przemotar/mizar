// B373: the pane's incoming stream records are applied at most once per animation frame. A busy run
// delivers dozens of records a second across panes, and one record = one React commit = one style /
// layout / paint pass (~10 ms of main thread each, measured with scripts/perf/busy-run.mjs). What
// arrives within one frame is applied in ONE task, in arrival order, so React batches every setState
// of those records into one commit; the reducers themselves are unchanged.
//
// What does NOT wait for the frame (it is applied at once, after everything queued before it, so the
// order stays the arrival order):
// - a record that ends or pauses a turn, or that the next action of the app reads at once: every type
//   other than the high-volume four below (`result`, `system`: turn_duration / local_command /
//   compact_boundary / a blocked prompt, the protocol-drift row, ...);
// - an `assistant` record carrying an AskUserQuestion (the question card);
// - everything while the document is hidden: no frame comes then (a minimized window), and the turn's
//   end, the attention state and the notification must not wait for him to look;
// - the queue is also flushed before any other event of the pane is handled (his own sent bubble, a
//   failed send, a system note, /clear, the Esc interrupt), so a record that arrived before it is never
//   applied after it.
// A timer backs the frame up (a window the compositor stops drawing without reporting it hidden).
// B443: a minimized window whose page still counts as visible (WebView2) draws frames nobody sees:
// there the high-volume records wait for one slow tick shared by every pane (HIDDEN_COALESCE_MS)
// instead of the next frame: one commit a second for all panes rather than one a frame (a timer per
// pane would be a commit per pane), and the restore applies what waits at once (use-stream-listeners.ts).
// The records that end a turn or ask him something still apply at once.
// B693: a pane he is not in uses the same shared tick at a shorter beat (UNFOCUSED_BEAT_MS): several
// working panes, each with records at its own moment, are drawn together, not one frame each. Going
// into the pane applies what waits at once, and so does the end of the reply on Claude Code's screen
// (use-live-reply.ts), so its text never goes before its record is drawn.

import type { StreamJsonEvent } from "@/lib/stream-json";
import { isWindowMinimized } from "@/lib/app-hidden";

/** The record types that arrive in bulk during a run and may wait for the frame. */
const FRAME_BATCHED_TYPES = new Set(["stream_event", "assistant", "user", "attachment"]);

/** Whether this record is applied at once (after the queue) rather than on the next frame. */
export function appliesImmediately(evt: StreamJsonEvent): boolean {
  const type = (evt as { type?: unknown }).type;
  if (typeof type !== "string" || !FRAME_BATCHED_TYPES.has(type)) return true;
  if (type === "assistant") {
    const content = (evt as { message?: { content?: unknown } }).message?.content;
    if (Array.isArray(content)) {
      return content.some(
        (b) => (b as { type?: unknown; name?: unknown })?.type === "tool_use"
          && (b as { name?: unknown }).name === "AskUserQuestion",
      );
    }
  }
  return false;
}

/** The longest a queued record waits when no frame comes (the frame normally comes first). */
export const FRAME_FALLBACK_MS = 100;
/** B443: how long the high-volume records gather while the window is minimized (frames still run). */
export const HIDDEN_COALESCE_MS = 1000;
/** B693: how long they gather in a visible pane that is not the active one. */
const UNFOCUSED_BEAT_MS = 400;

export interface FrameScheduler {
  requestFrame: (cb: () => void) => number;
  cancelFrame: (id: number) => void;
  setTimer: (cb: () => void, ms: number) => number;
  clearTimer: (id: number) => void;
  /** No frames come while this is true: records are applied at once. */
  isHidden: () => boolean;
  /** How long bulk records gather for the shared tick (B443 a minimized window, B693 a pane he is
   *  not in); 0 or absent = the next frame. */
  beatMs?: () => number;
  /** B443: apply this flush on the slow tick every pane shares (absent: a slow timer of its own). */
  coalesce?: (flush: () => number, ms: number) => void;
}

const coalesced = new Set<() => number>();
/** Stops the wait (the beat's timer, then its frame); null = no beat is running. */
let stopTick: (() => void) | null = null;
/** B443: every pane's gathered records on one tick, in one task, so React renders them together. B693:
 *  the task is a frame's own, as the active pane's is: applied from the timer, the list was read a row
 *  short of its end before it was pinned again. */
export function coalesceOnSharedTick(flush: () => number, ms: number): void {
  coalesced.add(flush);
  if (stopTick) return;
  const run = () => {
    stopTick?.();
    const due = [...coalesced];
    coalesced.clear();
    for (const f of due) f();
  };
  let frame = 0;
  let timer = setTimeout(() => {
    timer = setTimeout(run, FRAME_FALLBACK_MS);
    frame = requestAnimationFrame(run);
  }, ms);
  stopTick = () => {
    clearTimeout(timer);
    if (frame) cancelAnimationFrame(frame);
    stopTick = null;
  };
}
/** A batch that applied its queue on its own (a turn's end, the restore) leaves the tick; the last
 *  one out stops it. */
function leaveSharedTick(flush: () => number): void {
  if (coalesced.delete(flush) && !coalesced.size) stopTick?.();
}

const browserScheduler = (isActive: () => boolean): FrameScheduler => ({
  requestFrame: (cb) => requestAnimationFrame(cb),
  cancelFrame: (id) => cancelAnimationFrame(id),
  setTimer: (cb, ms) => window.setTimeout(cb, ms),
  clearTimer: (id) => window.clearTimeout(id),
  isHidden: () => typeof document !== "undefined" && document.visibilityState === "hidden",
  beatMs: () => (isWindowMinimized() ? HIDDEN_COALESCE_MS : isActive() ? 0 : UNFOCUSED_BEAT_MS),
  coalesce: coalesceOnSharedTick,
});

export interface StreamRecordBatch {
  /** Queue one record (or apply it at once, see the header); order is always arrival order. */
  push: (evt: StreamJsonEvent) => void;
  /** Apply everything queued now, synchronously; returns how many records it applied. */
  flush: () => number;
  /** Drop the scheduled frame and timer. What is still queued is applied first (a session change in
   *  a live pane), or dropped with `drop` (a closed pane: its stores are already cleared, and a record
   *  after the close was dropped before B373 too); later pushes follow the same choice. */
  dispose: (opts?: { drop?: boolean }) => void;
}

export function createStreamRecordBatch(
  apply: (evt: StreamJsonEvent) => void,
  /** Whether the pane is the active one, or (tests) a whole scheduler. */
  pace: FrameScheduler | (() => boolean) = () => true,
): StreamRecordBatch {
  const scheduler = typeof pace === "function" ? browserScheduler(pace) : pace;
  let queue: StreamJsonEvent[] = [];
  let frame = 0;
  let timer = 0;
  let disposed = false;
  let dropped = false;

  const unschedule = () => {
    if (scheduler.coalesce) leaveSharedTick(flush);
    if (frame) scheduler.cancelFrame(frame);
    if (timer) scheduler.clearTimer(timer);
    frame = 0;
    timer = 0;
  };

  const flush = (): number => {
    unschedule();
    let applied = 0;
    // a record applied here may lead to more pushes (it never does today); they keep their order
    while (queue.length) {
      const batch = queue;
      queue = [];
      for (const evt of batch) {
        applied++;
        try {
          apply(evt);
        } catch (err) {
          // one bad record must not drop the rest of the frame (each ran on its own before B373)
          console.error("[stream-record-batch] a record failed", err);
        }
      }
    }
    return applied;
  };

  const push = (evt: StreamJsonEvent) => {
    if (dropped) return;
    queue.push(evt);
    if (disposed || appliesImmediately(evt) || scheduler.isHidden()) {
      flush();
      return;
    }
    const beat = scheduler.beatMs?.() ?? 0;
    if (beat > 0) {
      if (scheduler.coalesce) scheduler.coalesce(flush, beat);
      else if (!timer) timer = scheduler.setTimer(flush, beat);
      return;
    }
    if (!frame) frame = scheduler.requestFrame(flush);
    if (!timer) timer = scheduler.setTimer(flush, FRAME_FALLBACK_MS);
  };

  const dispose = (opts?: { drop?: boolean }) => {
    if (opts?.drop) {
      unschedule();
      queue = [];
      dropped = true;
    } else {
      flush();
    }
    disposed = true;
  };

  return { push, flush, dispose };
}

/** The live panes' flushes, by session: a pane's own code outside the listener (an interrupt row, the
 *  rewind watch) applies that session's queue first, so it never overtakes a record that came before. */
const liveBatches = new Map<() => number, string | undefined>();
export function registerStreamRecordBatch(flush: () => number, sessionId?: string): () => void {
  liveBatches.set(flush, sessionId);
  return () => {
    liveBatches.delete(flush);
  };
}
/** Apply what this session's pane has queued, now; returns how many records that applied. */
export function flushStreamRecordsFor(sessionId: string | null | undefined): number {
  if (!sessionId) return 0;
  let applied = 0;
  for (const [flush, sid] of [...liveBatches]) if (sid === sessionId) applied += flush();
  return applied;
}
/** Apply what every pane has queued, now (tests). */
export function flushStreamRecords(): void {
  for (const flush of [...liveBatches.keys()]) flush();
}

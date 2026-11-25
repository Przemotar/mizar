// B411 stage 2b: a pane's copy of its session's screen, kept from the Rust screen model's frames
// (`src-tauri/src/screen_model.rs`; the wire format is its module doc). The frames arrive over a
// per-pane Tauri Channel (`screen_model_subscribe`), the first one a full frame; `ScreenFrameStore`
// applies them into a compact row model (trimmed text, style runs, the irregular cells), which
// `screen-buffer.ts` reads as an xterm-like buffer for the parsers. Used only while the app runs
// with `LC_SCREEN_MODEL=read`; the hidden xterm stays the source otherwise.

import { Channel, invoke } from "@tauri-apps/api/core";
import type { ScreenFrame, Run } from "@/lib/screen-shadow";

/** One buffer row as a frame sends it (the frame row minus its index). */
export interface ModelRow {
  /** `translateToString(true)` of the row, trailing whitespace trimmed. */
  readonly text: string;
  /** `[x, len, flags, fg]` over the styled cells. */
  readonly runs: readonly Run[];
  /** `[x, width, chars]` for every cell that is not one code point of width 1. */
  readonly cells?: readonly (readonly [number, number, string])[];
}

export const EMPTY_ROW: ModelRow = Object.freeze({ text: "", runs: Object.freeze([]) as readonly Run[] });

/** The rows of one session's active buffer, top to bottom: `history` scrollback rows, then `rows`. */
export class ScreenFrameStore {
  rows: ModelRow[] = [];
  cols = 0;
  /** The screen's height (xterm's `term.rows`). */
  height = 0;
  history = 0;
  alt = false;
  cursor: readonly [number, number] = [0, 0];
  seq = 0;
  /** A full frame was applied: the rows are the session's. */
  ready = false;
  /** Bumped by every applied frame (a cheap "did anything move" for a poller). */
  version = 0;

  /**
   * Applies one frame in the order the Rust module doc defines. A change frame before the first
   * full one is dropped (it is a change against rows this pane never had). True when applied.
   */
  apply(f: ScreenFrame): boolean {
    if (!f.full && !this.ready) return false;
    const out = f.full ? [] : this.rows.slice(Math.min(f.shift, this.rows.length));
    const len = f.history + f.rows;
    if (out.length > len) out.length = len;
    while (out.length < len) out.push(EMPTY_ROW);
    for (const l of f.lines) {
      out[l.i] = l.cells && l.cells.length ? { text: l.text, runs: l.runs, cells: l.cells } : { text: l.text, runs: l.runs };
    }
    this.rows = out;
    this.cols = f.cols;
    this.height = f.rows;
    this.history = f.history;
    this.alt = f.alt;
    this.cursor = f.cursor;
    this.seq = f.seq;
    this.ready = true;
    this.version++;
    return true;
  }
}

/** How often a reading pane asks whether its frames still come (`screen_model_status`). */
export const STATUS_POLL_MS = 2000;

/** What `screen_model_status` answers; `dropped` and `broken` mean the frames stopped for good. */
export type ScreenModelStatus = "live" | "idle" | "dropped" | "broken";

/**
 * Subscribes a channel to the session's frames (the next frame is a full one); returns the stop.
 * `onFrame` runs for every frame until the stop. With the mode off the subscription is a no-op.
 * B411 part 2a: `onLost` runs once when the frames stopped for good - the subscription failed, the
 * Rust side dropped the channel (a send failed), or the session's model panicked and was dropped
 * (`screen_model_status`, polled every `STATUS_POLL_MS`) - and the subscription ends; the pane
 * reads its hidden xterm again. A session whose reader ended (`idle`) keeps the subscription: a
 * re-attached session's new model sends to it.
 */
export function subscribeScreenFrames(
  sessionId: string,
  onFrame: (f: ScreenFrame) => void,
  onLost: (reason: string) => void = () => {},
): () => void {
  let stopped = false;
  let id: number | null = null;
  let poll: ReturnType<typeof setInterval> | null = null;
  const channel = new Channel<ScreenFrame>();
  channel.onmessage = (f) => {
    if (!stopped && f) onFrame(f);
  };
  const stop = () => {
    stopped = true;
    if (poll !== null) clearInterval(poll);
    poll = null;
    if (id !== null) void invoke("screen_model_unsubscribe", { sessionId, id }).catch(() => {});
    id = null;
  };
  const lost = (reason: string) => {
    if (stopped) return;
    stop();
    onLost(reason);
  };
  invoke<number | null>("screen_model_subscribe", { sessionId, onFrame: channel })
    .then((sub) => {
      if (typeof sub !== "number") return;
      if (stopped) {
        void invoke("screen_model_unsubscribe", { sessionId, id: sub }).catch(() => {});
        return;
      }
      id = sub;
      poll = setInterval(() => {
        if (stopped || id === null) return;
        invoke<ScreenModelStatus>("screen_model_status", { sessionId, id: sub })
          .then((s) => {
            if (s === "dropped" || s === "broken") lost(`the screen model's frames stopped (${s})`);
          })
          .catch((e) => lost(`the screen model's status failed (${String(e)})`));
      }, STATUS_POLL_MS);
    })
    .catch((e) => lost(`the frame subscription failed (${String(e)})`));
  return stop;
}

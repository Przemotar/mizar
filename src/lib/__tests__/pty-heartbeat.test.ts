// s837 point 28 — the busy heartbeat must come from a status line that MOVES, never from a repaint.
//
// The defect these pin (owner, 11:04): with the raw-terminal tile docked beside the session, his
// next composer message went to the QUEUE instead of to Claude — twice. Docking resizes the real
// PTY (measured on the live audit instance: the hidden parser buffer went 200x50 -> 72x38 at the
// moment the tile opened), Claude Code repaints for the new grid, and the repainted screen carries
// status-shaped lines. Under the old rule one such frame beat, `lastActivityTs` passed
// `lastEndTurnTs`, and the pane was busy for the 10-minute cap with nothing running.

import { describe, it, expect } from "vitest";
import {
  createHeartbeatState,
  noteRepaint,
  beatOnStatusFrame,
  REPAINT_QUIET_MS,
} from "../pty-heartbeat";
import { extractStatusFromLines } from "../pty-activity";

const T0 = 1_700_000_000_000;
/** past the initial quiet window, so each test states its own conditions */
const LATER = T0 + REPAINT_QUIET_MS + 1;

describe("the busy heartbeat", () => {
  it("does not beat on a frame identical to the previous one (a frozen screen)", () => {
    const s = createHeartbeatState(T0);
    beatOnStatusFrame(s, "Cooking|12s · ↓ 2.1k tokens", LATER);
    expect(beatOnStatusFrame(s, "Cooking|12s · ↓ 2.1k tokens", LATER + 100)).toBe(false);
    expect(beatOnStatusFrame(s, "Cooking|12s · ↓ 2.1k tokens", LATER + 3000)).toBe(false);
  });

  it("beats when the status line changes, as a running spinner's elapsed does", () => {
    const s = createHeartbeatState(T0);
    beatOnStatusFrame(s, "Cooking|12s · ↓ 2.1k tokens", LATER);
    expect(beatOnStatusFrame(s, "Cooking|13s · ↓ 2.4k tokens", LATER + 1000)).toBe(true);
  });

  it("does not beat on a status line APPEARING where the previous frame had none", () => {
    // This is what a replay/repaint looks like on its first frame. A real turn beats one tick
    // later, when the elapsed moves — and the operator's own send already marks the pane busy.
    const s = createHeartbeatState(T0);
    beatOnStatusFrame(s, null, LATER);
    expect(beatOnStatusFrame(s, "Cooking|12s · ↓ 2.1k tokens", LATER + 100)).toBe(false);
  });

  it("stays quiet through a repaint event even while the line changes (tile docked / resized)", () => {
    const s = createHeartbeatState(T0);
    beatOnStatusFrame(s, "Cooking|12s · ↓ 2.1k tokens", LATER);
    noteRepaint(s, LATER + 500); // the tile docked: the PTY was resized, Claude Code redraws
    expect(beatOnStatusFrame(s, "Cooking|12s · ↓ 2.1k tokens", LATER + 520)).toBe(false);
    expect(beatOnStatusFrame(s, "Reading 2 files|", LATER + 900)).toBe(false);
    // ...and work is believed again once the window closes
    beatOnStatusFrame(s, "Cooking|30s · ↓ 3.0k tokens", LATER + 500 + REPAINT_QUIET_MS + 1);
    expect(beatOnStatusFrame(s, "Cooking|31s · ↓ 3.1k tokens", LATER + 500 + REPAINT_QUIET_MS + 1100)).toBe(true);
  });

  it("does not beat on a REPLAYED conversation — the screen a `--resume` paints", () => {
    // The lines below are the shape `extractStatusFromLines` reads as a status out of ordinary
    // replayed history: no spinner is running, the screen is simply full of past activity lines.
    const replayed = [
      "⏺ I'll start by reading the card.",
      "● Reading 2 files…",
      "  ⎿ src/components/stream-view/StreamView.tsx",
      "⏺ Done.",
    ];
    const status = extractStatusFromLines(replayed);
    expect(status, "the parser does read a replayed activity line as a status").not.toBeNull();
    const key = `${status?.verb ?? ""}|${status?.detail}`;
    const s = createHeartbeatState(T0);
    // 200 frames of the same replayed screen — the terminal redrawing after the tile was docked.
    let beats = 0;
    for (let i = 0; i < 200; i++) {
      if (beatOnStatusFrame(s, key, LATER + i * 100)) beats += 1;
    }
    expect(beats).toBe(0);
  });
});

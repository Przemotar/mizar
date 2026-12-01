// B543 (report 2026-11-19-1016; the live trace in his log 2026-11-30 20:35: "subagents show: last row vs
// view bottom 0:511 1:371 · scrollTop 0:14975 1:15115 · view height 0:276") - he was reading 511 px above
// the end, the subagents panel took 140 px of the view, and the scroll owner moved the text 140 px up to
// keep the bottom of what he read (B214's rule for a growing composer); closing it moved it back down.
// A tray's resize now keeps the top: what he reads does not move, the tray covers the bottom.
import { describe, expect, it } from "vitest";
import { anchorForResize } from "@/components/claude/messages/transcript-scroll";
import { markTrayToggle, trayJustToggled } from "@/lib/tray-jitter-trace";

const TRAY_RESIZE_MS = 600; // tray-jitter-trace.ts's window (B751: no export only a test reads)

const READING = { kind: "row" as const, index: "41", offset: 120 };

describe("B543: a tray toggle keeps what he reads in place", () => {
  it("his case: the view 416 -> 276 under a tray - the row he reads keeps its offset from the top", () => {
    expect(anchorForResize(READING, { w: 885, h: 416 }, { w: 885, h: 276 }, false, true)).toEqual(READING);
    // and back when the tray closes
    expect(anchorForResize(READING, { w: 885, h: 276 }, { w: 885, h: 416 }, false, true)).toEqual(READING);
  });

  it("the composer growing (no tray) still keeps the bottom of what he reads (B214)", () => {
    expect(anchorForResize(READING, { w: 885, h: 416 }, { w: 885, h: 396 }, false)).toEqual({ ...READING, offset: 100 });
  });

  it("at the end nothing changes: the end is kept either way", () => {
    expect(anchorForResize({ kind: "end" }, { w: 885, h: 416 }, { w: 885, h: 276 }, false, true)).toEqual({ kind: "end" });
  });

  it("a resize counts as the tray's only shortly after its toggle in that same view", () => {
    const view = {} as Element;
    const other = {} as Element;
    expect(trayJustToggled(view, 1000)).toBe(false);
    markTrayToggle(view, 1000);
    expect(trayJustToggled(view, 1000 + TRAY_RESIZE_MS)).toBe(true);
    expect(trayJustToggled(view, 1001 + TRAY_RESIZE_MS)).toBe(false);
    expect(trayJustToggled(other, 1100)).toBe(false);
  });
});

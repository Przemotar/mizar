// B543 (report 2026-11-19-1016; the live trace in his log 2026-11-30 20:35: "subagents show: last row vs
// view bottom 0:511 1:371 · scrollTop 0:14975 1:15115 · view height 0:276") - he was reading 511 px above
// the end, the subagents panel took 140 px of the view, and the scroll owner moved the text 140 px up to
// keep the bottom of what he read (B214's rule for a growing composer); closing it moved it back down.
// B843: so did a panel that came, went or folded by itself. Only the composer's own growth moves the text.
import { describe, expect, it } from "vitest";
import { anchorForResize } from "@/components/claude/messages/transcript-scroll";

const READING = { kind: "row" as const, index: "41", offset: 120 };

describe("B543 / B843: what stands above the composer never moves what he reads", () => {
  it("the view shrinks or grows and the composer does not: the row he reads keeps its place", () => {
    expect(anchorForResize(READING, 0, false)).toEqual(READING);
  });

  it("the composer growing still keeps the bottom of what he reads (B214)", () => {
    expect(anchorForResize(READING, 20, false)).toEqual({ ...READING, offset: 100 });
  });

  it("at the end nothing changes: the end is kept either way", () => {
    expect(anchorForResize({ kind: "end" }, 20, false)).toEqual({ kind: "end" });
  });
});

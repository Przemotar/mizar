// B214 (owner report 2026-10-16 17:09): typing a long answer grew the composer, and the transcript he
// was reading (scrolled up, answering a long message point by point) slid under it. B27's anchor put
// the TOP row back after every resize; a height-only change now keeps the bottom of what he reads.
import { describe, it, expect } from "vitest";
import { anchorForResize } from "@/components/claude/messages/transcript-scroll";

const row = { kind: "row" as const, index: "24", offset: -40 };

describe("B214: which edge a resize keeps", () => {
  it("THE REPORT: the composer grows 171 px - the remembered row moves up 171 px (its bottom stays)", () => {
    expect(anchorForResize(row, { w: 900, h: 776 }, { w: 900, h: 605 }, false)).toEqual({ ...row, offset: -211 });
  });
  it("the composer shrinks after the send - it moves back down", () => {
    expect(anchorForResize({ ...row, offset: -211 }, { w: 900, h: 605 }, { w: 900, h: 776 }, false)).toEqual(row);
  });
  it("B27 unchanged: a width change (a swap, a pane added) keeps the top row", () => {
    expect(anchorForResize(row, { w: 900, h: 776 }, { w: 600, h: 500 }, true)).toEqual(row);
  });
  it("B27 unchanged: a swap in the same column (the pane's own height changes) keeps the top row", () => {
    expect(anchorForResize(row, { w: 900, h: 776 }, { w: 900, h: 400 }, true)).toEqual(row);
  });
  it("the end and no anchor are left alone", () => {
    expect(anchorForResize({ kind: "end" }, { w: 900, h: 776 }, { w: 900, h: 605 }, false)).toEqual({ kind: "end" });
    expect(anchorForResize(null, { w: 900, h: 776 }, { w: 900, h: 605 }, false)).toBeNull();
  });
});

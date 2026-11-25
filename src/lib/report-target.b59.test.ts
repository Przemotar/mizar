// B59 (owner report 2026-10-05 16:07): the report named the pane below the one he was working in.
// The active pane moves only when a pane is opened or picked, never on a click inside it, so it
// was the pane opened last. A report now follows the pane he last pressed in.
//
// FAILS BEFORE: reportTargetTabId / notePaneInteraction did not exist; every caller passed
// `activeTabId`.

import { describe, it, expect } from "vitest";
import { notePaneInteraction, reportTargetTabId } from "./report-events";

describe("B59 - which pane a report is about", () => {
  it("THE CASE: the pane he pressed in, not the one opened last", () => {
    notePaneInteraction("pane-above");
    expect(reportTargetTabId(["pane-above", "pane-below"], "pane-below")).toBe("pane-above");
  });

  it("a pane closed since falls back to the active one", () => {
    notePaneInteraction("pane-gone");
    expect(reportTargetTabId(["pane-above", "pane-below"], "pane-below")).toBe("pane-below");
  });

  it("no pane at all stays a launcher-wide report", () => {
    notePaneInteraction("pane-gone");
    expect(reportTargetTabId([], null)).toBeNull();
  });
});

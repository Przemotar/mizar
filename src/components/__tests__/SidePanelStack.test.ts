// @vitest-environment jsdom
// Covers nextPanelKind — the side-panel "+" rotation. s545 regression: "trace" was missing from
// the cycle, so from a Trace panel the + button added "files" (indexOf -1 → wrap to 0).
//
// s847 T1785 — THE SURVIVING TWIN. `src/components/SidePanelStack.test.tsx` was a second suite for
// the same function in the other convention, and the pair drifted: F17 added `subagents` to
// PANEL_CYCLE and only one copy was updated, so the other was red on the branch tip. The copy is
// deleted; its one unique assertion (the unknown-kind guard) lives at the bottom of this file, per
// the merge rule in `src/__tests__/no-duplicate-test-files.test.ts` — never a blind delete.

import { describe, it, expect } from "vitest";
import { nextPanelKind } from "../pane/SidePanelStack";
import type { SidePanelKind } from "@/stores/tabsStore";

describe("nextPanelKind — side-panel + rotation", () => {
  it("cycles through every kind and wraps (B72: no Trace; B264: no Terminal, Reader, Subagents)", () => {
    expect(nextPanelKind("files")).toBe("repo");
    // B61: a stored "diff" panel is the repo view now and cycles from its place.
    expect(nextPanelKind("diff")).toBe("files");
    // s545 still holds at the end of the cycle: wrap to files, never silently re-add.
    expect(nextPanelKind("repo")).toBe("files");
  });

  it("restarts at the first kind for an unknown/unlisted kind (no mis-wrap)", () => {
    expect(nextPanelKind("bogus" as SidePanelKind)).toBe("files");
    // B264: a kind removed since (a layout from an older build) restarts there too
    expect(nextPanelKind("terminal" as SidePanelKind)).toBe("files");
  });
});

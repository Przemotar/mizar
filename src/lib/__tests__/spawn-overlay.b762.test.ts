// B762: a resumed pane whose history is already drawn keeps it in view while its session attaches:
// the starting overlay is quiet there; a new session, a worktree step or an undrawn resume gets the card.
import { describe, expect, it } from "vitest";
import { historyDrawn, markHistoryDrawn, spawnOverlayLook } from "@/lib/spawn-overlay";

describe("B762: the starting overlay over a drawn history", () => {
  it("quiet only for a resume whose history is drawn, with no named step", () => {
    expect(spawnOverlayLook({ resumeUuid: "u1" }, true)).toBe("quiet");
    expect(spawnOverlayLook({ resumeUuid: "u1" }, false)).toBe("card");
    expect(spawnOverlayLook({ resumeUuid: null }, true)).toBe("card");
    expect(spawnOverlayLook({ resumeUuid: "u1", spawnPhase: "worktree" }, true)).toBe("card");
  });
  it("remembers which panes drew their history", () => {
    expect(historyDrawn("tab-b762")).toBe(false);
    markHistoryDrawn("tab-b762");
    expect(historyDrawn("tab-b762")).toBe(true);
  });
});

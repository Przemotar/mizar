// B762: a resumed pane keeps its own content in view while its session attaches: the starting overlay
// is quiet there (B842: before its history is drawn too - it says 'Loading session history'); a new
// session, a worktree step or a resume with no history gets the card.
import { describe, expect, it } from "vitest";
import { spawnOverlayLook } from "@/lib/spawn-overlay";

describe("B762: the starting overlay of a resumed pane", () => {
  it("quiet for a resume with no named step, the card for the rest", () => {
    expect(spawnOverlayLook({ resumeUuid: "u1" })).toBe("quiet");
    expect(spawnOverlayLook({ resumeUuid: "u1", noHistory: true })).toBe("card");
    expect(spawnOverlayLook({ resumeUuid: null })).toBe("card");
    expect(spawnOverlayLook({ resumeUuid: "u1", spawnPhase: "worktree" })).toBe("card");
  });
});

// B744: a new session's pane is in its starting state from the first frame; a resume keeps the
// short grace so a restored pane does not flash.

import { describe, it, expect } from "vitest";
import { spawnOverlayShown } from "@/lib/spawn-overlay";

const RESUME_SPAWN_GRACE_MS = 600; // spawn-overlay.ts's grace (B751: no export only a test reads)

const T = 1_000_000;

describe("B744: the starting overlay", () => {
  it("shows at once for a new session", () => {
    expect(spawnOverlayShown({ status: "spawning", spawnStartedAt: T }, T)).toBe(true);
  });

  it("waits the grace for a resume, then shows", () => {
    const t = { status: "spawning" as const, spawnStartedAt: T, resumeUuid: "abc" };
    expect(spawnOverlayShown(t, T + 100)).toBe(false);
    expect(spawnOverlayShown(t, T + RESUME_SPAWN_GRACE_MS + 1)).toBe(true);
  });

  it("shows at once for a named step, even on a resume", () => {
    expect(spawnOverlayShown({ status: "spawning", spawnStartedAt: T, resumeUuid: "abc", spawnPhase: "worktree" }, T)).toBe(true);
  });

  it("is gone once the pane is not spawning", () => {
    expect(spawnOverlayShown({ status: "ready", spawnStartedAt: T }, T)).toBe(false);
  });
});

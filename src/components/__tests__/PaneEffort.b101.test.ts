// B101 (owner 2026-10-09: "a resumed session gets effort medium although that agent had high").
// Claude Code does not restore a session's effort on a resume (measured on 2.1.295), so the spawn
// passes back the level the session last answered at, and until the first reply the bar shows
// THAT - not the settings guess, which read the global `effortLevel` and said medium.
import { describe, expect, it } from "vitest";
import { resolvePaneEffort } from "@/components/pane/PaneStatusline";

describe("resolvePaneEffort (B101)", () => {
  it("before the first reply, the spawn's --effort beats Claude Code's settings guess", () => {
    expect(resolvePaneEffort(null, undefined, "high", "medium")).toEqual({ level: "high", source: "spawn" });
  });

  it("a reply is the fact, the pane's own pick the intent - both outrank the spawn", () => {
    expect(resolvePaneEffort("xhigh", "low", "high", "medium")).toEqual({ level: "xhigh", source: "transcript" });
    expect(resolvePaneEffort(null, "low", "high", "medium")).toEqual({ level: "low", source: "override" });
  });

  it("no flag passed: the settings reading, and nothing at all is unknown", () => {
    expect(resolvePaneEffort(null, undefined, null, "medium")).toEqual({ level: "medium", source: "cc-setting" });
    expect(resolvePaneEffort(null, undefined, undefined, null)).toEqual({ level: null, source: "unknown" });
  });
});

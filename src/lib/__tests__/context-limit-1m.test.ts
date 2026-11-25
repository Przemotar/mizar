import { describe, it, expect } from "vitest";
import { contextLimitForDisplay, has1MContextMarker } from "@/lib/statusline-bridge";

// s836 point 7 / F5 (s835 audit, measured): `ctx %` floored EVERY session's window at 1 M, so a
// haiku session holding 38 032 tokens read "ctx 4 %" when the truth was 19.0 % of its 200 K window.
// A context bar that warns five times too late is worse than no bar.

describe("the 1M context floor needs the [1m] marker (s836 point 7 / F5)", () => {
  it("a haiku session is measured against haiku's window", () => {
    const limit = contextLimitForDisplay(["claude-haiku-4-5", null], 38_032);
    expect(limit).toBe(200_000);
    expect((38_032 / limit!) * 100).toBeCloseTo(19.0, 1);
  });

  it("a model that DOES carry [1m] still gets the 1M window", () => {
    expect(contextLimitForDisplay(["claude-opus-5[1m]", null], 38_032)).toBe(1_000_000);
  });

  it("observed tokens above the known window still widen it - a measurement outranks a table", () => {
    // resolveContextLimit's own rule: more tokens than the table knows about means the table is
    // behind, not that the session is impossible.
    expect(contextLimitForDisplay(["claude-haiku-4-5"], 400_000)).toBe(1_000_000);
  });

  it("has1MContextMarker reads Claude Code's own spelling", () => {
    expect(has1MContextMarker(["claude-opus-5[1m]"])).toBe(true);
    expect(has1MContextMarker(["claude-opus-5[1M]"])).toBe(true);
    expect(has1MContextMarker(["claude-opus-5", null, undefined])).toBe(false);
  });
});

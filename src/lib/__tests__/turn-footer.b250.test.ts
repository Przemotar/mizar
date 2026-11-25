// B250 A15 / B17 (QA run C03, C07, C16, C18, C30, C31, C40): the turn footer counted the time a
// permission card waited for the operator ("Forged for 15s" where Claude Code said 7s, "3m 23s" where
// it said 4s), printed "for 0s", and printed a bare verb with no duration ("Zested · done 12:32").

import { describe, it, expect } from "vitest";
import { turnFooterText } from "../turn-duration";

const base = { verb: "Brewed", usageText: "", doneText: " · done 12:10" };

describe("A15 / B17 the turn footer", () => {
  it("prints Claude Code's own duration when the record carries it", () => {
    expect(turnFooterText({ ...base, ccMs: 7_400, startedAt: 0, now: 15_000 })).toBe("✻ Brewed for 7s · done 12:10");
    expect(turnFooterText({ ...base, ccMs: 204_000, startedAt: 0, now: 999_000 })).toBe("✻ Brewed for 3m 24s · done 12:10");
  });

  it("falls back to the wall clock without the record", () => {
    expect(turnFooterText({ ...base, ccMs: null, startedAt: 1_000, now: 6_000 })).toBe("✻ Brewed for 5s · done 12:10");
  });

  it("no verb without a duration, and no 'for 0s'", () => {
    expect(turnFooterText({ ...base, ccMs: null, startedAt: null, now: 6_000 })).toBe("✻ done 12:10");
    expect(turnFooterText({ ...base, ccMs: 300, startedAt: 0, now: 300 })).toBe("✻ done 12:10");
    expect(turnFooterText({ verb: "Brewed", usageText: " · ↑1k ↓20", doneText: "", ccMs: null, startedAt: null, now: 0 })).toBe("✻ ↑1k ↓20");
  });
});

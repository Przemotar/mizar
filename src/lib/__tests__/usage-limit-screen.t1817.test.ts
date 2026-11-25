// @vitest-environment jsdom
//
// T1817 (owner s848 00:44): hitting the 5-hour limit showed "WAITING FOR YOUR ANSWER - The launcher
// cannot read this menu" with menu hints, over a session that had nothing to answer: Claude Code
// waits and continues by itself. MEASURED cause: the unknown-menu sensor (`looksLikeMenuButUnparsed`)
// needs two numbered rows + a choice hint; the screen had numbered PROSE ("1. Which replay camera…") and
// the limit banner's own "esc to cancel", which the hint regex took for a menu footer.
// `LIMIT_SCREEN` (`fixtures/limit-screen.ts`) is the owner's screenshot, transcribed row for row.

import { describe, it, expect } from "vitest";
import { looksLikeMenuButUnparsed } from "@/components/terminal/PtyLiveStatus";
import { parseUsageLimitBanner } from "@/lib/cc-usage-limit";
import { projectStatus } from "@/lib/refusal";
import { LIMIT_SCREEN } from "@/lib/__tests__/fixtures/limit-screen";


describe("T1817 the usage-limit screen", () => {
  it("is NOT an unknown menu", () => {
    expect(looksLikeMenuButUnparsed(LIMIT_SCREEN)).toBe(false);
  });

  it("a real menu with the same numbered rows is still one (the sensor is not blinded)", () => {
    expect(
      looksLikeMenuButUnparsed([
        "  1. Which replay camera is best?",
        "  2. How does the new kick play?",
        "  Enter to select · ↑/↓ to navigate · Esc to cancel",
      ]),
    ).toBe(true);
  });

  it("parses the limit state: which limit, CC's reset time, continuing automatically", () => {
    const limit = parseUsageLimitBanner(LIMIT_SCREEN)!;
    expect(limit.phase).toBe("auto-continue");
    expect(limit.resetsAt).toBe("1:30am");
    expect(limit.kind).toBe("session");
  });

  it("names the weekly limit and takes its reset from the `resets` row when the banner has none", () => {
    const limit = parseUsageLimitBanner([
      "  ⎿  You've hit your weekly limit · resets Mon 9am (Europe/Warsaw)",
      "● Usage limit reached · continuing automatically when it resets · esc to cancel",
    ])!;
    expect(limit.kind).toBe("weekly");
    expect(limit.resetsAt).toBe("Mon 9am");
  });

  it("the project row in the sidebar says the session is at its limit", () => {
    const limit = parseUsageLimitBanner(LIMIT_SCREEN);
    expect(projectStatus({ errorMessages: [], spawning: false, openCount: 1, limit }).text).toBe("limit · resumes 1:30am");
    expect(projectStatus({ errorMessages: [], spawning: false, openCount: 1, limit: null }).text).toBe("1 active");
  });
});

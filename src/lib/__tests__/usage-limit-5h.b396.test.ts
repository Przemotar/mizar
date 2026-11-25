// B396 (cc-update 2.1.316; Claude Code 2.1.312's changelog: "usage limit messages call the 5-hour
// window the '5-hour limit' instead of the 'session limit'"). The row read as a MODEL limit (the
// fallback kind), so the pane named the wrong limit. Both wordings are the 5-hour window.
import { describe, it, expect } from "vitest";
import { parseUsageLimitBanner } from "@/lib/cc-usage-limit";
import { LIMIT_SCREEN } from "@/lib/__tests__/fixtures/limit-screen";

const withRow = (row: string) =>
  LIMIT_SCREEN.map((l) => (/You've hit your session limit/.test(l) ? row : l));

describe("B396 - the 5-hour limit under its new name", () => {
  it("'You've hit your 5-hour limit' is the 5-hour (session) kind, its reset kept", () => {
    const limit = parseUsageLimitBanner(withRow("  ⎿  You've hit your 5-hour limit · resets 1:30am (Europe/Warsaw)"))!;
    expect(limit.kind).toBe("session");
    expect(limit.resetsAt ?? "").toContain("1:30am");
  });

  it("the old wording still reads the same (older Claude Code)", () => {
    expect(parseUsageLimitBanner(LIMIT_SCREEN)!.kind).toBe("session");
  });
});

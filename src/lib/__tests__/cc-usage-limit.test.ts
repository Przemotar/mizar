import { describe, it, expect } from "vitest";
import {
  parseUsageLimitBanner,
  resetClockFromCountdown,

} from "../cc-usage-limit";

/**
 * FIXTURES — the banner strings Claude Code 2.1.269 actually builds, taken from the shipped binary
 * (`strings ~/.local/share/claude/versions/2.1.269`), not from a guess about the wording. The
 * template functions are quoted in `cc-usage-limit.ts`'s header; these are those templates with
 * their runtime values filled in, wrapped in the leading spaces the TUI indents a notice with.
 *
 * `·` is U+00B7, exactly as CC emits it (`\xB7` in the bundle).
 */
const AUTO_AT = "  Usage limit reached · continuing automatically at 8:49pm · esc to cancel";
const AUTO_WHEN =
  "  Usage limit reached · continuing automatically when it resets · esc to cancel";
const AUTO_SHORTLY = "  Usage limit reached · continuing shortly · esc to cancel";
const AUTO_AGAIN =
  "  Usage limit reached again after you continued · continuing automatically at 9:15pm · the automatic-continue setting no longer ends this wait (esc or /rate-limit-options still can)";
const GRACE = "  Usage limit reached · finishing up";
const CREDITS = "  Usage limit reached · a little extra on us, then your credits";
const BARE = "  Usage limit reached";
const RESET_DONE = "  Your usage limit has reset · press enter to continue";

/** The real statusline capture the 5h figures come from (see cc-statusline.test.ts). */
const REAL_STATUSLINE = "  ctx: ? | 5h: 7% →0:52 | 7d: 48%/57%✓ | msg ? | opus-5 @high";

/** A screen with no banner — the normal case, and the one a false positive would ruin. */
const IDLE_SCREEN = [
  "> ",
  REAL_STATUSLINE,
  "  ⏵⏵ bypass permissions on (shift+tab to cycle) · /tasks to see subagents · ← for agents",
];

describe("parseUsageLimitBanner — one state per CC template", () => {
  it("reads auto-continue WITH Claude Code's own reset clock", () => {
    const b = parseUsageLimitBanner([...IDLE_SCREEN, AUTO_AT]);
    expect(b?.phase).toBe("auto-continue");
    expect(b?.resetsAt).toBe("8:49pm");
  });

  it("reads auto-continue when CC could not name a time", () => {
    const b = parseUsageLimitBanner([...IDLE_SCREEN, AUTO_WHEN]);
    expect(b?.phase).toBe("auto-continue");
    // No clock on screen → no clock reported. The chip must not fill this in.
    expect(b?.resetsAt).toBeNull();
  });

  it("reads the 'continuing shortly' variant as auto-continue too", () => {
    const b = parseUsageLimitBanner([...IDLE_SCREEN, AUTO_SHORTLY]);
    expect(b?.phase).toBe("auto-continue");
    expect(b?.resetsAt).toBeNull();
  });

  it("reads the second-hit variant (limit reached AGAIN after a continue)", () => {
    const b = parseUsageLimitBanner([...IDLE_SCREEN, AUTO_AGAIN]);
    expect(b?.phase).toBe("auto-continue");
    expect(b?.resetsAt).toBe("9:15pm");
  });

  it("reads the grace window as its own state — CC is still answering", () => {
    expect(parseUsageLimitBanner([...IDLE_SCREEN, GRACE])?.phase).toBe("grace");
    expect(parseUsageLimitBanner([...IDLE_SCREEN, CREDITS])?.phase).toBe("grace");
  });

  it("reads the post-reset prompt, which needs a keypress", () => {
    const b = parseUsageLimitBanner([...IDLE_SCREEN, RESET_DONE]);
    expect(b?.phase).toBe("reset-pending");
  });

  it("reads a bare 'Usage limit reached' as reached, promising no continuation", () => {
    expect(parseUsageLimitBanner([...IDLE_SCREEN, BARE])?.phase).toBe("reached");
  });

  it("takes the NEWEST frame when the buffer holds two banners", () => {
    // The terminal redraws in place; an earlier frame may be mid-redraw above the live one.
    const b = parseUsageLimitBanner([AUTO_AT, ...IDLE_SCREEN, RESET_DONE]);
    expect(b?.phase).toBe("reset-pending");
  });

  it("keeps CC's line verbatim for the tooltip", () => {
    expect(parseUsageLimitBanner([AUTO_AT])?.line).toBe(AUTO_AT.trim());
  });
});

describe("parseUsageLimitBanner — negative controls", () => {
  it("stays silent on an ordinary screen", () => {
    expect(parseUsageLimitBanner(IDLE_SCREEN)).toBeNull();
  });

  it("stays silent on an empty buffer", () => {
    expect(parseUsageLimitBanner([])).toBeNull();
    expect(parseUsageLimitBanner(["", "   ", ""])).toBeNull();
  });

  it("does not arm on PROSE that quotes the banner", () => {
    // The launcher's own transcript can quote these strings back at us — this file's commit
    // message does. A 160+ column paragraph is not a status row.
    const prose =
      "I checked the launcher and found that Claude Code prints 'Usage limit reached · continuing automatically at 8:49pm · esc to cancel' when the five-hour window runs out, which is the line the new chip parses out of the buffer.";
    expect(parseUsageLimitBanner([...IDLE_SCREEN, prose])).toBeNull();
  });
});

describe("resetClockFromCountdown — the one DERIVED value", () => {
  const now = new Date(2026, 8, 12, 19, 57, 0); // local 19:57

  it("turns CC's remaining-time countdown into a wall clock", () => {
    expect(resetClockFromCountdown("0:52", now)).toBe("20:49");
    expect(resetClockFromCountdown("3:07", now)).toBe("23:04");
  });

  it("pads and wraps past midnight", () => {
    expect(resetClockFromCountdown("4:10", new Date(2026, 8, 12, 21, 0, 0))).toBe("01:10");
  });

  it("refuses anything that is not CC's shape rather than guessing", () => {
    expect(resetClockFromCountdown(null, now)).toBeNull();
    expect(resetClockFromCountdown("", now)).toBeNull();
    expect(resetClockFromCountdown("soon", now)).toBeNull();
    expect(resetClockFromCountdown("0:75", now)).toBeNull(); // 75 is not a minute count
  });
});

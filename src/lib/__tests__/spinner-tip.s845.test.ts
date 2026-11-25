// L16 point 3 (owner, s845 10:34: "could we show those tips too?") — the TIP line Claude Code
// prints under its spinner.
//
// The tip is TUI-ONLY: nothing in the transcript carries it, so the only honest source is the
// screen the launcher already parses for the verb. The fixtures below are therefore not invented —
// they are the two captures of the real thing that this repo already holds:
//
//   src/lib/tui-fixtures/compact-progress.txt (line 33)  — under the `/compact` progress bar
//   tests/fixtures/pty-screens/composer-ghost-2.1.272-61x17-haiku-s841-tmux.raw — under a spinner
//
// Both draw `⎿  Tip: …` (U+23BF, then a NO-BREAK space). A hand-written `└ Tip:` would have
// passed a parser that the real screen walks straight past — the s804 scar.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { extractTip, extractStatusFromLines, extractActivity } from "@/lib/pty-activity";

const FIXTURES = join(__dirname, "..", "tui-fixtures");
const lines = (name: string) => readFileSync(join(FIXTURES, name), "utf8").split("\n");

describe("Claude Code's tip line (L16 point 3)", () => {
  it("THE CAPTURE: the tip under the /compact progress row is read verbatim", () => {
    expect(extractTip(lines("compact-progress.txt"))).toBe(
      "Continue your session in Claude Code Desktop with /desktop",
    );
  });

  it("the tip rides along with whatever status shape the screen has", () => {
    const status = extractStatusFromLines(lines("compact-progress.txt"));
    expect(status?.compact?.label).toBe("Compacting conversation");
    expect(status?.tip).toBe("Continue your session in Claude Code Desktop with /desktop");
  });

  it("the spinner shape from the live 2.1.272 capture", () => {
    // The row as the terminal emulator hands it over, NBSP and all.
    const screen = [
      "❯ Do not use any tool.",
      "✽ Newspapering… ",
      "  ⎿  Tip: Use /voice to enable push-to-talk dictation",
      "                               Ctrl+Y to paste deleted text",
    ];
    expect(extractTip(screen)).toBe("Use /voice to enable push-to-talk dictation");
    const status = extractStatusFromLines(screen);
    expect(status?.verb).toBe("Newspapering");
    expect(status?.tip).toBe("Use /voice to enable push-to-talk dictation");
  });

  it("a screen with no tip reports none — a tip never outlives the frame that printed it", () => {
    expect(extractTip(lines("agents-strip.txt"))).toBeNull();
    expect(extractTip(["✻ Hatching… (4s · ↓ 12 tokens)"])).toBeNull();
  });

  it("the tip is NOT mistaken for the work detail under an activity line", () => {
    const screen = [
      "● Reading 3 files…",
      "  ⎿  Tip: Use /memory to view and manage Claude memory",
    ];
    expect(extractActivity(screen)).toEqual({ summary: "Reading 3 files", detail: null });
    expect(extractTip(screen)).toBe("Use /memory to view and manage Claude memory");
  });
});

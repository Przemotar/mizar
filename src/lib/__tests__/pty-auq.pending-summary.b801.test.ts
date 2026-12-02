// B801 (his report 2.12 evening: "the chat jumped a bit up and down every fraction of a second, again";
// measured with qa-run C54: while a Bash permission waited, a 100 px row above the card came and went
// every ~4 s): Claude Code blinks the bullet of its folded tool row (`⏺ Searching for 1 pattern…
// (ctrl+o to expand)`) while a permission waits. With the bullet lit, the message reader took that row
// for the newest message (one row: no message); with it off, it walked up to the real message and
// glued the row onto it. So the message above the card was there every other blink.
//
// FAILS BEFORE: the lit frame gave no message, the dark one the message plus "Searching for 1 pattern…".
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseFixtureFile } from "@/lib/tui-drift";
import { parseAuqMenu } from "@/lib/pty-auq";

const FIXTURES = join(__dirname, "..", "tui-fixtures");
const screen = (name: string) => parseFixtureFile(readFileSync(join(FIXTURES, `${name}-2.1.334.txt`), "utf8"), name).lines;

describe("B801 - the message above a permission card does not blink with the tool row under it", () => {
  it("both blink phases read the same, and the folded tool row is never part of a message", () => {
    const lit = parseAuqMenu(screen("permission-pending-summary-lit"));
    const dark = parseAuqMenu(screen("permission-pending-summary-dark"));
    expect(lit?.source).toBe("permission");
    expect(dark?.source).toBe("permission");
    expect(dark?.pendingText).toBe(lit?.pendingText);
    expect(dark?.pendingText ?? "").not.toMatch(/Searching for 1 pattern/);
  });

  it("a message of two rows above the folded row is read whole in both phases", () => {
    const base = screen("permission-pending-summary-lit");
    const at = base.findIndex((l) => l.startsWith("⏺ Running the find command"));
    const two = [...base.slice(0, at + 1), "  Then I will read the list.", ...base.slice(at + 1)];
    const dark = two.map((l) => l.replace(/^⏺ Searching/, "  Searching"));
    expect(parseAuqMenu(two)?.pendingText).toBe("Running the find command now to list the first five .txt files under /usr/share.\nThen I will read the list.");
    expect(parseAuqMenu(dark)?.pendingText).toBe(parseAuqMenu(two)?.pendingText);
  });
});

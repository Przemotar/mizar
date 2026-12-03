// B812 (report 2026-12-02-2029): switching Sonnet 5.5 -> Opus 5.5 drew Claude Code 2.1.332's confirm
// and the pane said "Mizar cannot read this menu". FAILS BEFORE: its rule is U+2594, not a divider the
// confirm route knew, so the menu was not framed and read as nothing.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseAuqMenu } from "@/lib/pty-auq";

// the live reader trims each row's right end (xterm translateToString(true)); the capture keeps the padding
const screen = (name: string) =>
  readFileSync(join(__dirname, "..", "tui-fixtures", name), "utf8").split("\n---\n")[1]!.split("\n").map((l) => l.trimEnd());

describe("B812: the model-switch confirm of 2.1.332 is a card", () => {
  it("reads as Yes / No under its question, the footer no option's description", () => {
    const m = parseAuqMenu(screen("confirm-switch-model-2.1.332.txt"));
    expect(m?.header).toBe("Switch model?");
    expect(m?.options.map((o) => [o.index, o.label, o.desc ?? ""])).toEqual([
      [1, "Yes, switch to Opus 5.5", ""],
      [2, "No, go back", ""],
    ]);
    expect(m?.options[0]?.selected).toBe(true);
  });

  it("the 2.1.284 screen still reads the same", () => {
    const m = parseAuqMenu(screen("confirm-switch-model-2.1.284.txt"));
    expect(m?.header).toBe("Switch model?");
    expect(m?.options.map((o) => o.label)).toEqual(["Yes, switch to Sonnet 5.5", "No, go back"]);
  });
});

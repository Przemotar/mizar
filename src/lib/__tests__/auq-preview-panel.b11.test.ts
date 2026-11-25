import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseFixtureFile } from "@/lib/tui-drift";
import { parseAuqMenu, splitPreviewPanel } from "@/lib/pty-auq";

// B11 (owner report 2026-09-28, CC 2.1.284): an AskUserQuestion whose options carry a preview is
// drawn in two columns; the card glued the preview frame's text onto the option labels.
const screen = parseFixtureFile(
  readFileSync(resolve(__dirname, "../tui-fixtures", "auq-preview-panel-2.1.284.txt"), "utf8"),
  "auq-preview-panel-2.1.284.txt",
).lines;

describe("B11 the preview side panel", () => {
  const menu = parseAuqMenu(screen);

  it("parses the two options, with no frame text in any label or description", () => {
    expect(menu).not.toBeNull();
    // B514: the unnumbered "Chat about this" under the rule is the row after the options
    expect(menu!.options).toHaveLength(3);
    expect(menu!.options[2]).toMatchObject({ index: 3, label: "Chat about this", selected: false });
    // the wrapped "(Recommended)" is back on its label, not a description
    expect(menu!.options[0]!.label).toMatch(/\S \(Recommended\)$/);
    expect(menu!.options[0]!.desc).toBeUndefined();
    for (const o of menu!.options.slice(0, 2)) {
      expect(`${o.label} ${o.desc ?? ""}`).not.toMatch(/[│┌└─┬┴]|Motion|Notes: press|Chat about this/);
    }
    expect(menu!.options[0]!.selected).toBe(true);
  });

  it("keeps the panel's content as the highlighted option's preview", () => {
    const p = menu!.options[0]!.preview ?? "";
    expect(p.split("\n")[0]).toBe("Motion");
    expect(p).toContain("│ Always │ Only when I am not looking │ Off │");
    expect(p).toContain("Every finished turn and every question.");
    expect(menu!.options[1]!.preview).toBeUndefined();
  });

  it("the question is still read (its last row ends with the question mark)", () => {
    expect(menu!.header.trim().endsWith("?")).toBe(true);
  });

  it("leaves a screen without a side panel untouched", () => {
    const plain = ["❯ 1. Yes", "  2. No", "Enter to select · ↑/↓ to navigate · Esc to cancel"];
    expect(splitPreviewPanel(plain)).toEqual({ lines: plain, preview: null });
    // a box at the left edge (a code block in the answer) is not a side panel
    const box = ["┌──┐", "│ a│", "└──┘"];
    expect(splitPreviewPanel(box).preview).toBeNull();
  });
});

// B514 (report 2026-11-10-1137, MEASURED on 2.1.326): the card's "Chat about this" was refused ("is
// not row 4 there"): the preview layout draws it unnumbered, and the parse dropped it.
describe("B514 the preview layout's Chat row", () => {
  const read = (f: string) =>
    parseAuqMenu(parseFixtureFile(readFileSync(resolve(__dirname, "../tui-fixtures", f), "utf8"), f).lines);

  it("is the 4th row, and holds the caret after Down from the last option", () => {
    const idle = read("auq-preview-chat-row-2.1.326.txt")!;
    expect(idle.options.map((o) => [o.index, o.label, o.selected])).toEqual([
      [1, "Grid", true], [2, "Stack", false], [3, "Tabs", false], [4, "Chat about this", false],
    ]);
    const onChat = read("auq-preview-chat-caret-2.1.326.txt")!;
    expect(onChat.options.map((o) => o.selected)).toEqual([false, false, false, true]);
  });
});

// @vitest-environment jsdom
//
// s836 point 11 (owner decision) — the raw terminal is NOT a side panel of a session slot.
//
// s835 docked it into the owning pane's `SidePanelStack`, so it could only ever be a strip beside
// a conversation. The owner's decision: the dock target is a full GRID TILE (`TerminalTile`),
// taking its own slot and moved / resized / closed by the same mechanisms as a session tile. There
// is no fallback form of docking, so what this file pins is the ABSENCE - a second docking path
// reappearing is the regression.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const SRC = join(__dirname, "..", "..");
const read = (rel: string) => readFileSync(join(SRC, rel), "utf8");

describe("the raw terminal docks as its own grid tile, not as a side panel", () => {
  it("`rawterm` is gone from the side-panel kinds and from the + rotation", () => {
    const store = read("stores/tabsStore.ts");
    expect(store).not.toContain('"rawterm"');
    const stack = read("components/pane/SidePanelStack.tsx");
    expect(stack).not.toContain("RawTerminal");
    // The only mention left is the comment recording WHY the kind is gone.
    expect(stack.split("\n").filter((l) => l.includes("rawterm") && !l.trim().startsWith("//"))).toEqual([]);
  });

  it("the dock request from the terminal window opens a TILE", () => {
    const shell = read("components/pane/PaneShell.tsx");
    expect(shell).toContain("openTerminalTile");
    expect(shell).not.toContain('kind: "rawterm"');
  });

  it("the grid renders a terminal tile for a terminal tab", () => {
    const grid = read("components/pane/GridLayout.tsx");
    expect(grid).toContain("TerminalTile");
    expect(grid).toContain('tab.kind === "terminal"');
  });
});

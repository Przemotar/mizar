// B124 (owner report 2026-10-12 09:34): the pane menu's Terminal opens the raw terminal in its own
// window, not as a tile in the grid. FAILS BEFORE: the row called `openTerminalTile`.
import { describe, it, expect, vi, beforeEach } from "vitest";

const openPtyDebugWindow = vi.fn(async (_sid: string) => "detached_ptydebug_s1");
vi.mock("../ptydebug-window", () => ({ openPtyDebugWindow: (sid: string) => openPtyDebugWindow(sid) }));

import { openSessionTerminal } from "../open-session-terminal";
import { useTabsStore } from "@/stores/tabsStore";

describe("B124 - the session's terminal opens as its own window", () => {
  beforeEach(() => openPtyDebugWindow.mockClear());

  it("opens the window and leaves no terminal tile of that session in the grid", async () => {
    const closeTerminalTiles = vi.fn();
    const openTerminalTile = vi.fn();
    useTabsStore.setState({ closeTerminalTiles, openTerminalTile } as never);
    await openSessionTerminal("s1");
    expect(openPtyDebugWindow).toHaveBeenCalledWith("s1");
    expect(closeTerminalTiles).toHaveBeenCalledWith("s1");
    expect(openTerminalTile).not.toHaveBeenCalled();
  });

  it("the pane wires its Terminal row to it", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("src/components/pane/PaneShell.tsx", "utf8");
    const row = src.slice(src.indexOf("onDockRawTerminal={"), src.indexOf("onChipClick={"));
    expect(row).toContain("openSessionTerminal(");
    expect(row).not.toContain("openTerminalTile(");
  });
});

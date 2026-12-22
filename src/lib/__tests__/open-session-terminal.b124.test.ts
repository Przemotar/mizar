// B124 (owner report 2026-10-12 09:34): the pane menu's Terminal opens the raw terminal in its own
// window, not as a tile in the grid. FAILS BEFORE: the row called `openTerminalTile`.
import { describe, it, expect, vi, beforeEach } from "vitest";

const openPtyDebugWindow = vi.fn(async (_sid: string) => "detached_ptydebug_s1");
vi.mock("../ptydebug-window", () => ({ openPtyDebugWindow: (sid: string) => openPtyDebugWindow(sid) }));

const openSessionInTerminal = vi.fn(async (_uuid: string, _dir: string) => true);
vi.mock("../ipc/sessions", () => ({ openSessionInTerminal: (u: string, d: string) => openSessionInTerminal(u, d) }));

import { openInTerminal, openSessionTerminal } from "../open-session-terminal";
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

  // B909 (report 2026-12-22-1527, D0091): Terminal is the user's own terminal with Claude Code attached to the
  // session; the pane follows it. FAILS BEFORE: on a session another window held it showed one dead row.
  it("Terminal opens the session in the user's terminal, not Mizar's window", async () => {
    const closeTerminalTiles = vi.fn();
    useTabsStore.setState({ closeTerminalTiles } as never);
    await openInTerminal("s1", "/p");
    expect(openSessionInTerminal).toHaveBeenCalledWith("s1", "/p");
    expect(openPtyDebugWindow).not.toHaveBeenCalled();
    expect(closeTerminalTiles).toHaveBeenCalledWith("s1");
  });

  it("a session nothing can attach to, or no terminal here: the window of the pane's own terminal", async () => {
    useTabsStore.setState({ closeTerminalTiles: vi.fn() } as never);
    openSessionInTerminal.mockResolvedValueOnce(false);
    await openInTerminal("s1", "/p");
    expect(openPtyDebugWindow).toHaveBeenCalledTimes(1);
    openSessionInTerminal.mockRejectedValueOnce(new Error("no terminal found"));
    await openInTerminal("s1", "/p");
    expect(openPtyDebugWindow).toHaveBeenCalledTimes(2);
  });

  it("the pane wires its Terminal row to it", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("src/components/pane/PaneShell.tsx", "utf8");
    const row = src.slice(src.indexOf("onDockRawTerminal={"), src.indexOf("onChipClick={"));
    expect(row).toContain("openInTerminal(");
    expect(row).not.toContain("openTerminalTile(");
  });
});

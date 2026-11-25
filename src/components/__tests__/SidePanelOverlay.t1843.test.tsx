// @vitest-environment jsdom
//
// T1843 visual audit H6 (s850): the side rail never collapsed. In a quarter pane of a 4-pane grid
// the conversation kept ~250 px next to the 300 px Context rail, and with the file drawer open the
// table scrolled sideways and the status line was cut ("perms: s"). Below 720 px of PANE width the
// stack now floats over the conversation, with a scrim that closes it.
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SIDE_PANEL_OVERLAY_PX, sidePanelMode } from "@/lib/narrow-layout";
import { SidePanelStack } from "../pane/SidePanelStack";
import type { Tab } from "@/stores/tabsStore";

afterEach(cleanup);

const TAB = {
  tabId: "t1",
  agentId: "api",
  label: "api",
  status: "ready",
  overrides: {},
  sidePanels: [{ kind: "files", order: 0 }],
} as unknown as Tab;

describe("T1843 H6 - sidePanelMode", () => {
  it("a pane under 720 px floats the stack; 720 and wider keeps the column", () => {
    expect(SIDE_PANEL_OVERLAY_PX).toBe(720);
    expect(sidePanelMode(440)).toBe("overlay");
    expect(sidePanelMode(719)).toBe("overlay");
    expect(sidePanelMode(720)).toBe("column");
    expect(sidePanelMode(1400)).toBe("column");
  });
  it("B61: the 460 px repo view keeps the same ~420 px of conversation, so it floats sooner", () => {
    expect(sidePanelMode(879, 460)).toBe("overlay");
    expect(sidePanelMode(880, 460)).toBe("column");
    expect(sidePanelMode(719, 300)).toBe("overlay");
  });
  it("an unmeasured pane keeps the column that has always shipped", () => {
    expect(sidePanelMode(0)).toBe("column");
    expect(sidePanelMode(Number.NaN)).toBe("column");
  });
});

describe("T1843 H6 - the overlay stack", () => {
  it("as a column: no scrim, no overlay class", () => {
    render(<SidePanelStack tab={TAB} />);
    expect(screen.getByTestId("side-stack").getAttribute("data-mode")).toBe("column");
    expect(screen.getByTestId("side-stack").className).not.toContain("is-overlay");
    expect(screen.queryByTestId("side-stack-scrim")).toBeNull();
  });

  it("as an overlay: a scrim that closes it, and Esc closes it too", () => {
    const dismiss = vi.fn();
    render(<SidePanelStack tab={TAB} overlay onDismiss={dismiss} />);
    const stack = screen.getByTestId("side-stack");
    expect(stack.className).toContain("is-overlay");
    expect(stack.getAttribute("role")).toBe("dialog");
    fireEvent.click(screen.getByTestId("side-stack-scrim"));
    expect(dismiss).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(stack, { key: "Escape" });
    expect(dismiss).toHaveBeenCalledTimes(2);
  });

  it("the pane passes its own measured width through sidePanelMode", () => {
    const shell = readFileSync(join(__dirname, "..", "pane", "PaneShell.tsx"), "utf8");
    // B61: plus the stack's width when the (wider) repo view is open.
    expect(shell).toMatch(/overlay=\{\s*sidePanelMode\(\s*paneWidth,[\s\S]*?REPO_STACK_PX[\s\S]*?\) === "overlay"\s*\}/);
  });
});

describe("B264 a removed panel kind", () => {
  it("a layout holding Terminal / Reader / Subagents panels from an older build draws none of them", () => {
    const old = { ...TAB, sidePanels: [{ kind: "terminal", order: 0 }, { kind: "reader", order: 1 }, { kind: "subagents", order: 2 }] } as unknown as Tab;
    render(<SidePanelStack tab={old} />);
    expect(screen.queryByTestId("side-stack")).toBeNull();
  });
});

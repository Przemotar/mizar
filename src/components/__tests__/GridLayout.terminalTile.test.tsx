// @vitest-environment jsdom
//
// s839 owner observation 12: "Why do the panes not split in half? And I cannot swap the session
// pane with the terminal pane." — two sessions plus a docked raw terminal came up as a
// full-height left pane over a split right column, and the terminal tile had no drag grip at all.
//
// Two properties are asserted here, because in jsdom only one of them is visible in the DOM:
//   1. the GRID TEMPLATE the component renders (inline style) — even tracks, no dominant pane;
//   2. the STYLESHEET rule for that layout — jsdom loads no CSS, so an area map (`p1` spanning
//      both rows) would survive an even inline template unseen. The rule text is read from disk.
// Plus the swap: the terminal tile must drag onto a session tile, reorder the grid, and the
// reordered session list must be what a relaunch restores (the snapshot in localStorage).
// B224: the drag is a pointer gesture on the grip (`use-pane-drag.ts`), no HTML5 drag and drop.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, cleanup, fireEvent } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// The pane's chrome (xterm, tauri IPC, the transcript pipeline) is out of scope here, but the
// drag-swap it takes part in is not: the stand-in wires the SAME production hook the real
// PaneShell uses, so the gesture under test is the real one on both ends.
vi.mock("../pane/PaneShell", () => ({
  PaneShell: ({ tab, slot }: { tab: { tabId: string }; slot?: number }) => {
    const drag = usePaneDrag(tab.tabId);
    return (
      <div className="lc-pane" data-testid="pane" data-tab={tab.tabId} {...{ [GRID_TAB_ATTR]: tab.tabId }} style={slot ? { order: slot } : undefined}>
        <span className="drag-grip" {...drag.gripProps} />
      </div>
    );
  },
}));
vi.mock("@/components/terminal/RawTerminal", () => ({
  RawTerminal: () => <div data-testid="raw-terminal-host" />,
}));

import { GridLayout } from "../pane/GridLayout";
import { GRID_TAB_ATTR, usePaneDrag } from "@/lib/use-pane-drag";
import { useTabsStore } from "@/stores/tabsStore";
import { usePaneSizesStore } from "@/stores/paneSizesStore";
import type { Tab } from "@/stores/tabsStore";

const TABS_KEY = "claude-launcher:last-tabs";

function session(i: number): Tab {
  return {
    tabId: `s${i}`,
    agentId: `agent${i}`,
    label: `agent${i}`,
    status: "ready" as const,
    overrides: {},
    session: {
      session_id: `sess-${i}`,
      agent_id: `agent${i}`,
      working_dir: "/tmp",
      spawned_at: "",
    } as never,
  };
}
function terminal(forSession: number): Tab {
  return {
    tabId: `term-sess-${forSession}`,
    kind: "terminal",
    terminalFor: `sess-${forSession}`,
    agentId: `agent${forSession}`,
    label: `agent${forSession}`,
    status: "ready" as const,
    overrides: {},
    session: null,
  };
}

function css(rel: string): string {
  return readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
}
/** The body of every `.lc-grid-3` rule in a stylesheet, concatenated. */
function rulesFor(sheet: string, selector: string): string {
  const out: string[] = [];
  const re = new RegExp(`(^|[,}\\s])${selector.replace(".", "\\.")}\\s*\\{([^}]*)\\}`, "g");
  let m: RegExpExecArray | null;
  while ((m = re.exec(sheet))) out.push(m[2]!);
  return out.join("\n");
}

beforeEach(() => {
  window.localStorage.clear();
  usePaneSizesStore.setState({ byCount: {} });
  useTabsStore.setState({ tabs: [], activeTabId: null, soloTabId: null });
});
afterEach(cleanup);

describe("pane grid with a docked terminal tile (s839 obs 12)", () => {
  it("s841 obs 16: two equal columns, the right one split in half", () => {
    const tabs = [session(1), terminal(1), session(2)];
    const { container } = render(<GridLayout tabs={tabs} agents={[]} cliOptions={null} />);
    const grid = container.querySelector(".lc-grid") as HTMLElement;
    const cols = grid.style.gridTemplateColumns.split(" ").map((s) => parseFloat(s));
    const rows = grid.style.gridTemplateRows.split(" ").map((s) => parseFloat(s));
    // `fr`, so the 8 px gutters come off the row before the split instead of overflowing it.
    expect(grid.style.gridTemplateColumns).toMatch(/fr$/);
    expect(cols).toEqual([50, 50]);
    expect(rows).toEqual([50, 50]);
  });

  it("maps the three tiles onto the areas: first tile left, the other two stacked right", () => {
    const sheets = css("../../styles.css") + "\n" + css("../../shell.css");
    const body = rulesFor(sheets, ".lc-grid-3");
    expect(body).toMatch(/grid-template-areas:\s*"p1 p2"\s*"p1 p3"/);
    // T1828: keyed on the VISIBLE slot (a minimized pane stays in the child list, so nth-child would count it).
    expect(sheets).toMatch(/\.lc-grid-3\s*>\s*\[data-slot="1"\]\s*\{\s*grid-area:\s*p1/);
  });

  it("the row handle covers only the right column, where the boundary actually is", () => {
    const tabs = [session(1), terminal(1), session(2)];
    const { container } = render(<GridLayout tabs={tabs} agents={[]} cliOptions={null} />);
    const rowHandle = container.querySelector(".lc-splitter-h") as HTMLElement;
    expect(rowHandle).toBeTruthy();
    expect(rowHandle.style.left).toBe("50%");
  });

  it("renders the terminal as an ordinary tile with the same drag grip as a session", () => {
    const tabs = [session(1), terminal(1), session(2)];
    const { container } = render(<GridLayout tabs={tabs} agents={[]} cliOptions={null} />);
    const tile = container.querySelector('[data-testid="terminal-tile"]') as HTMLElement;
    expect(tile).toBeTruthy();
    expect(tile.querySelector('[data-testid="terminal-tile-grip"]')).toBeTruthy();
    // Only the grip drags, exactly as on a session pane (B213) — a draggable tile body would fight
    // with selecting text in the terminal, and the header has its own clicks.
    const header = tile.querySelector('[data-testid="terminal-tile-header"]') as HTMLElement;
    expect(header.hasAttribute("draggable")).toBe(false);
    expect(tile.querySelector('[data-testid="terminal-tile-grip"]')!.hasAttribute("data-pane-grip")).toBe(true);
    expect(tile.getAttribute(GRID_TAB_ATTR)).toBe("term-sess-1");
  });

  it("drag-swaps with a session tile and persists the new order for the next launch", () => {
    useTabsStore.setState({ tabs: [session(1), terminal(1), session(2)] });
    const { container } = render(
      <GridLayout tabs={useTabsStore.getState().tabs} agents={[]} cliOptions={null} />,
    );
    const grip = container.querySelector('[data-testid="terminal-tile-grip"]') as HTMLElement;
    // jsdom lays nothing out: layout 3 by hand - s1 left (both rows), the terminal top right, s2 below it
    const boxes: Record<string, [number, number, number, number]> = {
      s1: [0, 0, 500, 700],
      "term-sess-1": [506, 0, 500, 347],
      s2: [506, 353, 500, 347],
    };
    for (const [id, [left, top, width, height]] of Object.entries(boxes)) {
      const el = container.querySelector(`[${GRID_TAB_ATTR}="${id}"]`) as HTMLElement;
      el.getBoundingClientRect = () => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) });
    }
    // the middle of s2 (slot 3): a swap
    fireEvent.pointerDown(grip, { pointerId: 1, button: 0, buttons: 1, clientX: 520, clientY: 10 });
    fireEvent.pointerMove(window, { pointerId: 1, buttons: 1, clientX: 760, clientY: 500 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 760, clientY: 500 });

    expect(useTabsStore.getState().tabs.map((t) => t.tabId)).toEqual(["s1", "s2", "term-sess-1"]);
    // What a relaunch reads back: sessions in the new order, and no terminal tile masquerading
    // as a session to be respawned.
    const snap = JSON.parse(window.localStorage.getItem(TABS_KEY) ?? "[]") as { agentId: string }[];
    expect(snap.map((t) => t.agentId)).toEqual(["agent1", "agent2"]);
  });
});

// @vitest-environment jsdom
//
// s836 point S - the two loops that pinned the WebView at ~100 % CPU, each with the owner's own
// before/after measurement (`ps`, WebContent process):
//
//   S-1  docked terminal tile OPEN   100.0 / 106.0 / 101.3 %   ->  tile closed:  16.2 / 15.9 / 14.3 %
//   S-2  "File diffs: Expanded" ON   100.1 / 101.5 / 100.3 %   ->  switch off:   19.9 / 17.2 / 20.6 %
//
// S-1 was a fit loop: ResizeObserver -> applyFit -> a fresh grid object published upward -> tile
// state -> re-render -> layout -> ResizeObserver, with no exit condition.
// S-2 was render churn: an expanded diff recomputes its whole line diff on every render, and the
// pane above it re-renders on a one-second clock. Forty of them, once a second.
//
// These tests pin the exit conditions, not the CPU number.

import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { gridChanged, FIT_DEBOUNCE_MS } from "@/lib/terminal-fit";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const rdvRenders = vi.fn();
vi.mock("react-diff-viewer-continued", () => ({
  __esModule: true,
  default: (props: Record<string, unknown>) => {
    rdvRenders(props);
    return <div data-testid="rdv" />;
  },
  DiffMethod: { LINES: "diffLines", WORDS: "diffWords" },
}));

vi.mock("@/components/terminal/RawTerminal", () => ({
  RawTerminal: ({ onGrid }: { onGrid?: (g: { cols: number; rows: number }) => void }) => {
    // What the real component does on every observation: hand the grid over as a NEW object.
    onGrid?.({ cols: 76, rows: 44 });
    return <div data-testid="raw-terminal-stub" />;
  },
}));

import { TerminalTile } from "@/components/terminal/TerminalTile";
import type { Tab } from "@/stores/tabsStore";

const src = (rel: string) => readFileSync(join(__dirname, "..", "..", rel), "utf8");

afterEach(cleanup);

describe("S-1: the fit loop has an exit condition", () => {
  it("an identical proposal is not a change, however often it is observed", () => {
    expect(gridChanged(null, { cols: 76, rows: 44 })).toBe(true);
    expect(gridChanged({ cols: 76, rows: 44 }, { cols: 76, rows: 44 })).toBe(false);
    expect(gridChanged({ cols: 76, rows: 44 }, { cols: 76, rows: 45 })).toBe(true);
    expect(gridChanged({ cols: 76, rows: 44 }, { cols: 80, rows: 44 })).toBe(true);
  });

  it("RawTerminal returns from applyFit before any state, callback or pty_resize", () => {
    const code = src("components/terminal/RawTerminal.tsx");
    const body = code.slice(code.indexOf("const applyFit"));
    const guard = body.indexOf("if (!gridChanged(applied, grid)) return;");
    expect(guard).toBeGreaterThan(0);
    // everything expensive sits AFTER the guard
    for (const marker of ["setGrid(grid)", "gridRef.current?.(grid)", "ptyResize(", "t.resize("]) {
      expect(body.indexOf(marker)).toBeGreaterThan(guard);
    }
    // and the observer is debounced rather than running the body per frame
    expect(code).toContain("FIT_DEBOUNCE_MS");
    expect(FIT_DEBOUNCE_MS).toBe(50);
  });

  it("the tile keeps its grid state identical when the numbers do not move", () => {
    const tab: Tab = { tabId: "t1", terminalFor: "s1", agentId: "alpha", label: "alpha", session: null, status: "ready", overrides: {} };
    const { rerender } = render(<TerminalTile tab={tab} isActive={false} isSolo={false} />);
    const first = screen.getByTestId("terminal-tile-size").textContent;
    // The stub republishes an equal-but-new object on every render; the tile must not treat that
    // as news (that is the half of the loop that lives outside RawTerminal).
    for (let i = 0; i < 20; i += 1) rerender(<TerminalTile tab={tab} isActive={false} isSolo={false} />);
    expect(screen.getByTestId("terminal-tile-size").textContent).toBe(first);
    expect(first).toContain("76x44");
  });
});


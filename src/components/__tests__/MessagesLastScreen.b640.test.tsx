// @vitest-environment jsdom
//
// E11 / B640 part 3 (2): a restored history is first drawn as its last screen of plain rows - no
// list measuring them - and the list mounts after; his wheel or press on that pane mounts it at once.

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup, fireEvent } from "@testing-library/react";

vi.mock("react-virtuoso", () => ({
  Virtuoso: () => <div data-testid="virtuoso-stub" />,
}));

import { Messages } from "@/components/claude/Messages";
import type { RenderedMessage } from "@/lib/claude-session";

const msgs = (n: number): RenderedMessage[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `history-${i}`,
    role: i % 2 ? "assistant" : "user",
    contentBlocks: [{ type: "text", text: `message ${i}` }],
    timestamp: i + 1,
    finalized: true,
  })) as unknown as RenderedMessage[];

afterEach(cleanup);

describe("a restored pane's first paint", () => {
  it("draws only the last screen's rows, the newest last, with no list", () => {
    const scroller = document.createElement("div");
    const { queryByTestId, getByTestId } = render(<Messages messages={msgs(200)} scrollParent={scroller} staticScreen sessionId="s1" />);
    expect(queryByTestId("virtuoso-stub")).toBeNull();
    const screen = getByTestId("transcript-last-screen");
    const rows = [...screen.querySelectorAll(":scope > [data-index]")];
    expect(rows.length).toBeGreaterThan(5);
    expect(rows.length).toBeLessThan(60);
    expect(rows[rows.length - 1]!.textContent).toContain("message 199");
    expect(screen.textContent).not.toContain("message 100");
  });

  it("mounts the list once the history is no longer static", () => {
    const scroller = document.createElement("div");
    const { rerender, queryByTestId } = render(<Messages messages={msgs(200)} scrollParent={scroller} staticScreen sessionId="s1" />);
    rerender(<Messages messages={msgs(200)} scrollParent={scroller} staticScreen={false} sessionId="s1" />);
    expect(queryByTestId("transcript-last-screen")).toBeNull();
    expect(queryByTestId("virtuoso-stub")).not.toBeNull();
  });

  it("his wheel or press on the pane asks for the list at once; typing in a field does not", () => {
    const scroller = document.createElement("div");
    const field = document.createElement("textarea");
    scroller.appendChild(field);
    const onReach = vi.fn();
    render(<Messages messages={msgs(200)} scrollParent={scroller} staticScreen sessionId="s1" onReach={onReach} />);
    fireEvent.keyDown(field, { key: "ArrowUp" });
    expect(onReach).not.toHaveBeenCalled();
    fireEvent.wheel(scroller, { deltaY: -100 });
    expect(onReach).toHaveBeenCalledTimes(1);
    fireEvent.pointerDown(scroller);
    expect(onReach).toHaveBeenCalledTimes(2);
  });
});

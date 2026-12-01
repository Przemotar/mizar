// @vitest-environment jsdom
//
// E19 / B625: while 8 panes stream, each new row is measured by the list, and the measure kept the
// row's height under the pane's width (B640 part 3). That width was read from the scroll parent
// (`clientWidth`) inside EVERY row's measure: a forced layout of the streaming pane per row, 467 ms
// of 5 s of main thread on the reference load. The width is read when the scroll parent appears and
// when it resizes, never by a row's measure.

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup } from "@testing-library/react";

type ItemSize = (el: HTMLElement, field: "offsetHeight" | "offsetWidth") => number;
const captured: { itemSize: ItemSize | null } = { itemSize: null };

vi.mock("react-virtuoso", () => ({
  Virtuoso: ({ itemSize }: { itemSize?: ItemSize }) => {
    captured.itemSize = itemSize ?? null;
    return <div data-testid="virtuoso-stub" />;
  },
}));

import { Messages } from "@/components/claude/Messages";
import type { RenderedMessage } from "@/lib/claude-session";

const msgs = (n: number): RenderedMessage[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `m-${i}`,
    role: i % 2 ? "assistant" : "user",
    contentBlocks: [{ type: "text", text: `message ${i}` }],
    timestamp: i + 1,
    finalized: true,
  })) as unknown as RenderedMessage[];

afterEach(() => {
  cleanup();
  captured.itemSize = null;
});

describe("B625: a row's measure reads no layout of the pane", () => {
  it("measuring rows never reads the scroll parent's width", () => {
    const scroller = document.createElement("div");
    let widthReads = 0;
    Object.defineProperty(scroller, "clientWidth", {
      get: () => {
        widthReads += 1;
        return 640;
      },
    });
    render(<Messages messages={msgs(40)} scrollParent={scroller} sessionId="s-b625" />);
    const measure = captured.itemSize!;
    expect(measure).toBeTypeOf("function");
    const before = widthReads;
    for (let i = 0; i < 40; i++) {
      const row = document.createElement("div");
      row.dataset.index = String(i);
      Object.defineProperty(row, "offsetHeight", { value: 30 + i });
      expect(measure(row, "offsetHeight")).toBe(30 + i);
    }
    expect(widthReads).toBe(before);
  });
});

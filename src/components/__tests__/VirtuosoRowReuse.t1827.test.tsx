// @vitest-environment jsdom
//
// T1827 - scroll on a long conversation. Virtuoso calls `itemContent` for every mounted row on each
// of its own commits (a range change, a measured height). The harness counted 47 302 component
// renders for a 120-step scroll of a 1 605-record transcript: every mounted row re-rendered on
// every step. Pinned here: within one render of Messages, asking for the same row twice hands back
// the SAME element (React then skips that subtree), and a new render of Messages builds rows anew.

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup } from "@testing-library/react";
import type { ReactNode } from "react";

type ItemContent = (i: number, d: unknown, ctx?: unknown) => ReactNode;
const captured: { itemContent: ItemContent | null; data: unknown[] } = { itemContent: null, data: [] };

vi.mock("react-virtuoso", () => ({
  Virtuoso: ({ data, itemContent }: { data?: unknown[]; itemContent?: ItemContent }) => {
    captured.itemContent = itemContent ?? null;
    captured.data = data ?? [];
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
  captured.itemContent = null;
  captured.data = [];
});

describe("the list", () => {
  it("THE CASE: the same row asked for twice in one render is the same element", () => {
    const scroller = document.createElement("div");
    render(<Messages messages={msgs(4)} scrollParent={scroller} />);
    const item = captured.itemContent!;
    expect(item).toBeTypeOf("function");
    expect(captured.data.length).toBeGreaterThan(0);
    const first = item(0, captured.data[0]);
    expect(first).not.toBeNull();
    expect(item(0, captured.data[0])).toBe(first);
  });

  it("a new render of Messages rebuilds a row whose inputs changed (T1894: an unchanged row is kept)", () => {
    const scroller = document.createElement("div");
    const { rerender } = render(<Messages messages={msgs(4)} scrollParent={scroller} />);
    const before = captured.itemContent!(0, captured.data[0]);
    rerender(<Messages messages={msgs(5)} scrollParent={scroller} />);
    expect(captured.itemContent!(0, captured.data[0])).not.toBe(before);
  });
});

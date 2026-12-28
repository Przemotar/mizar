// @vitest-environment jsdom
//
// B289: a streaming group re-renders with every tool row that joins it, and every observability
// event (a Read, a result's byte count) landed in the store that every mounted row subscribed to.
// Measured in the gate with four panes streaming: the main-thread cost grew with the rows on screen
// (28 rows 394 ms/s, 336 rows 614). A row now renders once when it mounts and again only when its
// own facts change: its block, its duration, its result size, the files its script read.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, cleanup, act } from "@testing-library/react";

vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readFileBase64: vi.fn().mockResolvedValue(null),
}));

// Count the renders of NewActionRow by the title it computes once per render.
const rowTitleCalls = vi.fn();
vi.mock("@/lib/conversation-new", async (orig) => {
  const m = await orig<typeof import("@/lib/conversation-new")>();
  return {
    ...m,
    rowTitle: (...args: Parameters<typeof m.rowTitle>) => {
      rowTitleCalls(args[0].toolUseId);
      return m.rowTitle(...args);
    },
  };
});

import { NewActionGroup } from "@/components/conversation/NewConversation";
import type { GroupItem } from "@/lib/action-grouping";
import { PaneSessionContext } from "@/components/claude/pane-session-context";
import { useConversationStyleStore } from "@/stores/conversationStyleStore";
import { useObservabilityStore } from "@/stores/observabilityStore";
import type { ObservabilityEvent } from "@/lib/tauri";

const S = "s-b289";
const inPane = (node: React.ReactNode) => <PaneSessionContext.Provider value={S}>{node}</PaneSessionContext.Provider>;

const bash = (n: number): GroupItem => ({
  kind: "tool",
  msgId: `m${n}`,
  block: {
    type: "tool_use",
    toolUseId: `tu_${n}`,
    toolName: "Bash",
    input: { command: `node tools/run.mjs --case ${n}` },
    result: { content: `case ${n}: ok\n`, isError: false },
  },
});

const toolEvent = (n: number, timestamp: number): ObservabilityEvent =>
  ({ kind: "tool", session_id: S, tool_use_id: `tu_${n}`, tool_name: "Bash", summary: `case ${n}`, turn: 1, timestamp }) as ObservabilityEvent;
const resultEvent = (n: number, timestamp: number, bytes: number): ObservabilityEvent =>
  ({ kind: "tool_result", session_id: S, tool_use_id: `tu_${n}`, bytes, is_error: false, turn: 1, timestamp }) as ObservabilityEvent;

// open while it runs: the rows are what this counts (the default folds it, B935)
beforeEach(() => useConversationStyleStore.getState().setActionGroups("done"));
afterEach(() => {
  cleanup();
  rowTitleCalls.mockClear();
  useObservabilityStore.getState().clearSession(S);
});

/** How many times each row rendered since the last clear. */
const rendersByRow = () => {
  const by = new Map<string, number>();
  for (const [id] of rowTitleCalls.mock.calls as [string][]) by.set(id, (by.get(id) ?? 0) + 1);
  return by;
};

describe("B289 - a streaming group's rows render only when their own facts change", () => {
  it("a row that joins the group renders itself; the twenty before it do not render again", () => {
    const items = Array.from({ length: 20 }, (_, i) => bash(i));
    const { rerender } = render(inPane(<NewActionGroup items={items} />));
    expect(rowTitleCalls).toHaveBeenCalledTimes(20);
    rowTitleCalls.mockClear();

    rerender(inPane(<NewActionGroup items={[...items, bash(20)]} />));
    const by = rendersByRow();
    expect(by.get("tu_20")).toBe(1);
    expect([...by.keys()].filter((id) => id !== "tu_20")).toEqual([]);
  });

  it("an observability event for one call re-renders that row alone", () => {
    const items = Array.from({ length: 20 }, (_, i) => bash(i));
    render(inPane(<NewActionGroup items={items} />));
    rowTitleCalls.mockClear();

    // the call and its result for row 7: its duration and size are now known
    act(() => {
      useObservabilityStore.getState().appendEvent(toolEvent(7, 1000));
    });
    act(() => {
      useObservabilityStore.getState().appendEvent(resultEvent(7, 1400, 512));
    });
    const by = rendersByRow();
    expect([...by.keys()]).toEqual(["tu_7"]);

    // an event for a call that is not on screen: no row renders
    rowTitleCalls.mockClear();
    act(() => {
      useObservabilityStore.getState().appendEvent(toolEvent(99, 2000));
    });
    expect(rowTitleCalls).not.toHaveBeenCalled();
  });
});

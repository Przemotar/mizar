// @vitest-environment jsdom
//
// T1838 - the New conversation style on screen, one test per owner rule (s849 14:30-15:11):
//   - Classic stays the default; New is behind the switch;
//   - the group header lists the actions and shows errors; a click on "1 error" opens the group at
//     the error;
//   - B264: no usage numbers, no session-start row and no injection rows in the stream, and the
//     machinery Claude Code injects (`isMeta` user records) is still never drawn as his bubble.
// FAILS BEFORE: none of these components existed.

import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, within } from "@testing-library/react";

vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),

  getContextLoadText: vi.fn().mockResolvedValue("hook body"),
}));

import { Messages } from "@/components/claude/Messages";
import { NewActionGroup, NewActionRow } from "@/components/conversation/NewConversation";
import { PaneSessionContext } from "@/components/claude/pane-session-context";
import { useObservabilityStore } from "@/stores/observabilityStore";
import { useTabsStore } from "@/stores/tabsStore";
import { __resetConversationStyleStoreForTests, useConversationStyleStore } from "@/stores/conversationStyleStore";
import { __clearHandMemoryForTests } from "@/stores/paneExpandStore";
import type { GroupItem } from "@/lib/action-grouping";
import type { RenderedMessage } from "@/lib/claude-session";
import type { ObservabilityEvent } from "@/lib/tauri";

const S = "s-new";

function call(turn: number, id: string, ts: number, total: number, output: number): ObservabilityEvent {
  return {
    kind: "context_growth",
    session_id: S,
    fresh_tokens: 0,
    cache_creation_tokens: 0,
    cache_creation_5m: 0,
    cache_creation_1h: 0,
    cache_read_tokens: total - 2,
    input_tokens: 2,
    output_tokens: output,
    api_call_id: id,
    turn,
    timestamp: ts,
  };
}
const toolEv = (id: string, name: string, ts: number): ObservabilityEvent => ({
  kind: "tool",
  session_id: S,
  tool_use_id: id,
  tool_name: name,
  summary: "",
  turn: 1,
  timestamp: ts,
});
const result = (id: string, ts: number, bytes: number): ObservabilityEvent => ({
  kind: "tool_result",
  session_id: S,
  tool_use_id: id,
  bytes,
  is_error: false,
  turn: 1,
  timestamp: ts,
});

/** t1 (Read) is alone in its round: +1.8k measured, 300 ms. */
const EVENTS: ObservabilityEvent[] = [
  { kind: "context_load", session_id: S, record_uuid: "u-md", label: "instructions", detail: "/repo/CLAUDE.md | Project", bytes: 5229, turn: 0, timestamp: 1 },
  call(1, "c1", 1_000, 10_000, 100),
  toolEv("t1", "Read", 1_010),
  result("t1", 1_310, 1_800),
  call(1, "c2", 1_400, 11_900, 50),
  { kind: "context_load", session_id: S, record_uuid: "u-hook", label: "hook", detail: "PostToolUse", bytes: 700, turn: 1, timestamp: 1_500 },
];

const read = (id: string, isError = false): GroupItem => ({
  kind: "tool",
  msgId: "a1",
  block: {
    type: "tool_use",
    toolUseId: id,
    toolName: id === "t1" ? "Read" : "Bash",
    input: id === "t1" ? { file_path: "/repo/src/Sheet.tsx" } : { command: "pnpm lint" },
    result: { content: isError ? "Exit code 1" : "a\nb\n", isError },
  },
});

const inPane = (node: React.ReactNode) => <PaneSessionContext.Provider value={S}>{node}</PaneSessionContext.Provider>;

beforeEach(() => {
  __clearHandMemoryForTests(); // a row remembers its toggle by its call id (B879)
  cleanup();
  __resetConversationStyleStoreForTests();
  useConversationStyleStore.getState().setActionGroups("done"); // open while it runs: what this reads (the default folds it, B935)
  useObservabilityStore.setState({ eventsBySession: { [S]: EVENTS } });
  useTabsStore.setState({
    tabs: [
      {
        tabId: "tab1",
        agentId: "a",
        label: "a",
        status: "ready",
        overrides: {},
        sidePanels: [],
        session: { session_id: S, agent_id: "a", working_dir: "/repo", spawned_at: "" },
      },
    ],
    activeTabId: "tab1",
  } as never);
});

describe("the stream", () => {
  it("draws the quiet rows and nothing of the hidden context: no session-start row, no hook row", () => {
    const msgs: RenderedMessage[] = [
      { id: "u1", role: "user", contentBlocks: [{ type: "text", text: "fix it" }], timestamp: 900, finalized: true },
      { id: "a1", role: "assistant", contentBlocks: [read("t1").block as never], timestamp: 1_005, finalized: true },
      { id: "a2", role: "assistant", contentBlocks: [{ type: "text", text: "Done." }], timestamp: 1_600, finalized: true },
    ];
    render(inPane(<Messages messages={msgs} sessionId={S} />));
    // B484: a one-step group is its row alone - no folded header to open first (B415 folds cards of
    // two or more steps)
    expect(screen.queryByTestId("nc-group-header")).toBeNull();
    expect(screen.getAllByTestId("nc-action-row")).toHaveLength(1);
    expect(screen.getByText("Done.")).toBeTruthy();
    expect(screen.queryByTestId("nc-session-start")).toBeNull();
    expect(screen.queryByTestId("nc-injection-row")).toBeNull();
    expect(screen.queryByTestId("nc-usage-column")).toBeNull();
    expect(screen.queryByTestId("nc-context-marker")).toBeNull();
  });

  // B264 (U3 caveat): the injection rows that once drew Claude Code's machinery are gone; the isMeta
  // user records they folded must still stay hidden, never become his own bubble.
  it("an isMeta 'injected context' user record is not drawn, with or without observability events", () => {
    const msgs: RenderedMessage[] = [
      { id: "u1", role: "user", contentBlocks: [{ type: "text", text: "fix it" }], timestamp: 900, finalized: true },
      {
        id: "meta",
        role: "user",
        originLabel: "injected context",
        contentBlocks: [{ type: "text", text: "<system-reminder>MACHINERY TEXT</system-reminder>" }],
        timestamp: 950,
        finalized: true,
      },
      { id: "a2", role: "assistant", contentBlocks: [{ type: "text", text: "Done." }], timestamp: 1_600, finalized: true },
    ];
    for (const events of [EVENTS, []]) {
      useObservabilityStore.setState({ eventsBySession: { [S]: events } });
      render(inPane(<Messages messages={msgs} sessionId={S} />));
      expect(screen.getByText("fix it")).toBeTruthy();
      expect(document.body.textContent).not.toContain("MACHINERY TEXT");
      cleanup();
    }
  });
});

describe("the group header", () => {
  it("lists the actions, shows the error in red and opens the group AT the error on click", () => {
    render(inPane(<NewActionGroup items={[read("t1"), read("t2", true)]} />));
    const header = screen.getByTestId("nc-group-header");
    expect(header.textContent).toContain("Read Sheet.tsx");
    expect(header.textContent).toContain("ran lint");
    // A group opens with its steps showing; a click on the header folds it.
    fireEvent.click(header);
    expect(screen.queryByTestId("nc-action-row")).toBeNull();
    fireEvent.click(screen.getByTestId("nc-group-errors"));
    const rows = screen.getAllByTestId("nc-action-row");
    const errRow = rows.find((r) => r.getAttribute("data-nc-error") === "true")!;
    // T1876 item 3: the measured detail line is Debug-only; the row itself is what opened.
    expect(within(errRow).getAllByRole("button")[0]!.getAttribute("aria-expanded")).toBe("true");
  });

  it("a partial Read row carries its stat right after the name", () => {
    render(
      inPane(
        <NewActionRow
          block={{
            type: "tool_use",
            toolUseId: "r",
            toolName: "Read",
            input: { file_path: "/x/a.ts", offset: 40, limit: 81 },
            result: { content: "x", isError: false, meta: { file: { numLines: 81, startLine: 40, totalLines: 188 } } },
          }}
        />,
      ),
    );
    expect(screen.getByTestId("nc-row-stat").textContent).toBe("lines 40-120 of 188");
  });
});

// @vitest-environment jsdom
//
// B415 (owner's pick 2026-11-01): "shouldn't these actions be collapsed by default rather than
// expanded - do we have this in the options?" The groups of the turn that runs stay open; once the
// turn ends they fold to their summary line; Settings > Conversation "Action groups: Folded when
// done / Always open"; the pane menu's Expand all / Collapse all still wins; a group he toggled by
// hand keeps the maintainer's choice when the turn ends and when it scrolls away and back.
// Review fixes: a user row landing mid-turn does not fold the turn's earlier groups; a turn paused on
// a question / permission card is still running; a brief spinner gap does not fold and reopen them.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, act } from "@testing-library/react";
import { Messages } from "@/components/claude/Messages";
import { PaneSessionContext } from "@/components/claude/pane-session-context";
import { ConversationSection } from "@/components/settings/sections";
import { __resetConversationStyleStoreForTests, K_ACTION_GROUPS, useConversationStyleStore } from "@/stores/conversationStyleStore";
import { __clearHandMemoryForTests, forgetPaneExpand, groupDefaultOpen, rememberedHand, rememberHand, usePaneExpandStore } from "@/stores/paneExpandStore";
import { groupsBeforeTurn, TURN_END_GRACE_MS } from "@/lib/live-groups";
import { groupActions } from "@/lib/action-grouping";
import type { RenderedMessage } from "@/lib/claude-session";

const S = "s-b415";

const tool = (id: string, done: boolean) => ({
  type: "tool_use" as const,
  toolUseId: id,
  toolName: "Bash",
  input: { command: `echo ${id}` },
  ...(done ? { result: { content: id, isError: false } } : {}),
});

const user = (id: string, text: string, ts: number): RenderedMessage => ({ id, role: "user", contentBlocks: [{ type: "text", text }], timestamp: ts, finalized: true });
const tools = (id: string, ts: number, a: string, b: string, done: boolean): RenderedMessage => ({
  id,
  role: "assistant",
  contentBlocks: [tool(a, true), tool(b, done)] as never,
  timestamp: ts,
  finalized: true,
});

/** Turn 1 finished (two commands, a reply); turn 2 runs (its second command has no result yet). */
const TWO_TURNS = (secondDone: boolean): RenderedMessage[] => [
  user("u1", "first", 100),
  tools("a1", 110, "t1", "t2", true),
  { id: "a1r", role: "assistant", contentBlocks: [{ type: "text", text: "First done." }], timestamp: 120, finalized: true },
  user("u2", "second", 200),
  tools("a2", 210, "t3", "t4", secondDone),
];

const inPane = (node: React.ReactNode) => <PaneSessionContext.Provider value={S}>{node}</PaneSessionContext.Provider>;
const headers = () => screen.getAllByTestId("nc-group-header").map((h) => h.getAttribute("aria-expanded"));

beforeEach(() => {
  cleanup();
  window.localStorage.clear();
  __resetConversationStyleStoreForTests();
  useConversationStyleStore.getState().setActionGroups("done"); // the choice under test; the default is B935's
  __clearHandMemoryForTests();
  usePaneExpandStore.setState({ bySession: {} });
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

/** The turn's end is taken once it has stayed ended for the grace. */
const graceOver = () => act(() => void vi.advanceTimersByTime(TURN_END_GRACE_MS + 10));

describe("B415 the fold rule", () => {
  it("open while the turn runs, folded once it is done; 'Always open' keeps every group open", () => {
    expect(groupDefaultOpen("done", false)).toBe(true);
    expect(groupDefaultOpen("done", true)).toBe(false);
    expect(groupDefaultOpen("open", true)).toBe(true);
    expect(groupDefaultOpen("open", false)).toBe(true);
    // B585 (18): a call a hook refused stays open after its turn, as Claude Code shows it
    expect(groupDefaultOpen("done", true, true)).toBe(true);
  });
});

describe("B415 in the conversation", () => {
  it("a finished turn's group is folded next to the running turn's open group; the end folds it", () => {
    const { rerender } = render(inPane(<Messages messages={TWO_TURNS(false)} sessionId={S} turnInProgress />));
    expect(headers()).toEqual(["false", "true"]);
    rerender(inPane(<Messages messages={TWO_TURNS(true)} sessionId={S} turnInProgress={false} />));
    graceOver();
    expect(headers()).toEqual(["false", "false"]);
  });

  it("the end is held for the grace: a spinner gap shorter than it never folds the running groups", () => {
    const { rerender } = render(inPane(<Messages messages={TWO_TURNS(false)} sessionId={S} turnInProgress />));
    rerender(inPane(<Messages messages={TWO_TURNS(false)} sessionId={S} turnInProgress={false} />));
    expect(headers()).toEqual(["false", "true"]);
    act(() => void vi.advanceTimersByTime(TURN_END_GRACE_MS / 2));
    expect(headers()).toEqual(["false", "true"]);
    rerender(inPane(<Messages messages={TWO_TURNS(false)} sessionId={S} turnInProgress />));
    graceOver();
    expect(headers()).toEqual(["false", "true"]);
  });

  it("a turn paused on a question or permission card is still running: its groups stay open while he answers", () => {
    const { rerender } = render(inPane(<Messages messages={TWO_TURNS(false)} sessionId={S} turnInProgress />));
    rerender(inPane(<Messages messages={TWO_TURNS(false)} sessionId={S} turnInProgress={false} turnPaused />));
    graceOver();
    expect(headers()).toEqual(["false", "true"]);
    // he answers, the turn goes on, then ends
    rerender(inPane(<Messages messages={TWO_TURNS(false)} sessionId={S} turnInProgress />));
    rerender(inPane(<Messages messages={TWO_TURNS(true)} sessionId={S} turnInProgress={false} />));
    graceOver();
    expect(headers()).toEqual(["false", "false"]);
  });

  it("a user row landing mid-turn (a delivered message, a worker report) does not fold the turn's earlier groups", () => {
    const { rerender } = render(inPane(<Messages messages={TWO_TURNS(true).slice(0, 3)} sessionId={S} />));
    expect(headers()).toEqual(["false"]);
    // turn 2 starts with his prompt and runs a group (its step lands running, then finishes)
    rerender(inPane(<Messages messages={TWO_TURNS(false)} sessionId={S} turnInProgress />));
    rerender(inPane(<Messages messages={TWO_TURNS(true)} sessionId={S} turnInProgress />));
    expect(headers()).toEqual(["false", "true"]);
    // a message lands between tool calls, then the turn runs another group
    const mid = [...TWO_TURNS(true), user("u3", "also check the docs", 300), tools("a3", 310, "t5", "t6", false)];
    rerender(inPane(<Messages messages={mid} sessionId={S} turnInProgress />));
    expect(headers()).toEqual(["false", "true", "true"]);
    rerender(inPane(<Messages messages={mid} sessionId={S} turnInProgress={false} />));
    graceOver();
    expect(headers()).toEqual(["false", "false", "false"]);
  });

  it("a turn armed before its prompt row lands does not reopen the previous turn's groups", () => {
    const first = TWO_TURNS(true).slice(0, 3);
    const { rerender } = render(inPane(<Messages messages={first} sessionId={S} />));
    rerender(inPane(<Messages messages={first} sessionId={S} turnInProgress />));
    expect(headers()).toEqual(["false"]);
    rerender(inPane(<Messages messages={TWO_TURNS(false)} sessionId={S} turnInProgress />));
    expect(headers()).toEqual(["false", "true"]);
  });

  it("restored history (no turn running on load) shows every group folded", () => {
    render(inPane(<Messages messages={TWO_TURNS(true)} sessionId={S} />));
    expect(headers()).toEqual(["false", "false"]);
  });

  it("'Always open' (Settings > Conversation) keeps every group open, and switching it applies at once", () => {
    act(() => useConversationStyleStore.getState().setActionGroups("open"));
    render(inPane(<Messages messages={TWO_TURNS(true)} sessionId={S} />));
    expect(headers()).toEqual(["true", "true"]);
    act(() => useConversationStyleStore.getState().setActionGroups("done"));
    expect(headers()).toEqual(["false", "false"]);
  });

  it("a hand toggle holds when the turn ends: the running group folded by hand stays folded, a finished one opened stays open", () => {
    const { rerender } = render(inPane(<Messages messages={TWO_TURNS(false)} sessionId={S} turnInProgress />));
    const [first, second] = screen.getAllByTestId("nc-group-header");
    fireEvent.click(first!); // open the finished turn's group
    fireEvent.click(second!); // fold the running one
    expect(headers()).toEqual(["true", "false"]);
    rerender(inPane(<Messages messages={TWO_TURNS(true)} sessionId={S} turnInProgress={false} />));
    graceOver();
    expect(headers()).toEqual(["true", "false"]);
  });

  it("a running group he folded and opened again stays open after the end", () => {
    const { rerender } = render(inPane(<Messages messages={TWO_TURNS(false)} sessionId={S} turnInProgress />));
    const second = screen.getAllByTestId("nc-group-header")[1]!;
    fireEvent.click(second);
    fireEvent.click(second);
    rerender(inPane(<Messages messages={TWO_TURNS(true)} sessionId={S} turnInProgress={false} />));
    graceOver();
    expect(headers()).toEqual(["false", "true"]);
  });

  it("a hand toggle survives the group unmounting (a virtualized row scrolled away and back)", () => {
    const { unmount } = render(inPane(<Messages messages={TWO_TURNS(true)} sessionId={S} />));
    fireEvent.click(screen.getAllByTestId("nc-group-header")[0]!);
    expect(headers()).toEqual(["true", "false"]);
    unmount();
    render(inPane(<Messages messages={TWO_TURNS(true)} sessionId={S} />));
    expect(headers()).toEqual(["true", "false"]);
  });

  it("the pane menu's Expand all / Collapse all still opens and folds every group", () => {
    render(inPane(<Messages messages={TWO_TURNS(false)} sessionId={S} turnInProgress />));
    act(() => usePaneExpandStore.getState().setAll(S, true));
    expect(headers()).toEqual(["true", "true"]);
    act(() => usePaneExpandStore.getState().setAll(S, false));
    expect(headers()).toEqual(["false", "false"]);
  });
});

describe("B415 the turn's start", () => {
  it("the groups a turn finds are earlier turns'; a step already running, or (mounting mid-turn) a group after the last prompt, is its own", () => {
    const units = groupActions(TWO_TURNS(false));
    const ids = units.filter((u) => u.kind === "group").map((u) => (u as { id: string }).id);
    expect([...groupsBeforeTurn(units, false)]).toEqual([ids[0]]);
    expect([...groupsBeforeTurn(units, true)]).toEqual([ids[0]]);
    const allDone = groupActions(TWO_TURNS(true));
    expect(groupsBeforeTurn(allDone, false).size).toBe(2);
    expect(groupsBeforeTurn(allDone, true).size).toBe(1);
  });

  it("a closed pane forgets its group toggles and its Expand all", () => {
    rememberHand(S, "g1", { open: true, gen: 0 });
    rememberHand("other", "g1", { open: true, gen: 0 });
    usePaneExpandStore.getState().setAll(S, true);
    forgetPaneExpand(S);
    expect(rememberedHand(S, "g1")).toBeNull();
    expect(rememberedHand("other", "g1")).not.toBeNull();
    expect(usePaneExpandStore.getState().bySession[S]).toBeUndefined();
  });
});

describe("B415 Settings > Conversation", () => {
  it("offers 'One line' (the default, B935), 'Folded when done' and 'Always open', and stores the pick", () => {
    __resetConversationStyleStoreForTests();
    render(<ConversationSection />);
    const choice = screen.getByTestId("action-groups-choice");
    const radios = [...choice.querySelectorAll("[role='radio']")];
    expect(radios.map((r) => r.textContent)).toEqual(["One line", "Folded when done", "Always open"]);
    expect(radios[0]!.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(radios[2]!);
    expect(useConversationStyleStore.getState().actionGroups).toBe("open");
    expect(window.localStorage.getItem(K_ACTION_GROUPS)).toBe("open");
  });
});

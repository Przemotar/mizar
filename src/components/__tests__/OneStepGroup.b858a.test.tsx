// @vitest-environment jsdom
//
// B858a (qa-run on Claude Code 2.1.332, C03 and C33): a one-step group drew a header that only
// repeated its row - "Edited 1 file (+1 -1)" above "Edited notes.txt +1 -1", "Ran a command · 1 error"
// above "Ran sleep 30 · error · Blocked: ..." - and about 1.5 s after the turn ended the header
// folded (B415), hiding the file name and the reason. DESIGN "Say a thing once": a header that would
// only repeat its one row goes, so a one-step group is its row and has nothing to fold. Groups of two
// or more steps keep their header and still fold when their turn ends (B415, the owner's pick).

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, act, fireEvent } from "@testing-library/react";
import { Messages } from "@/components/claude/Messages";
import { PaneSessionContext } from "@/components/claude/pane-session-context";
import { __resetConversationStyleStoreForTests } from "@/stores/conversationStyleStore";
import { __clearHandMemoryForTests, groupDefaultOpen, usePaneExpandStore } from "@/stores/paneExpandStore";
import { NewActionGroup } from "@/components/conversation/NewConversation";
import { TURN_END_GRACE_MS } from "@/lib/live-groups";
import { buildGroupHeader, headerRepeatsRow } from "@/lib/conversation-new";
import type { GroupItem } from "@/lib/action-grouping";
import type { RenderedMessage } from "@/lib/claude-session";

const S = "s-b858a";
const inPane = (node: React.ReactNode) => <PaneSessionContext.Provider value={S}>{node}</PaneSessionContext.Provider>;

// C03: Claude Code's screen read "Update(notes.txt) / Added 1 line, removed 1 line / 2 -old value / 2 +new value".
const editNotes = {
  type: "tool_use" as const,
  toolUseId: "e1",
  toolName: "Edit",
  input: { file_path: "C:\\scratch\\C03\\notes.txt", old_string: "old value", new_string: "new value" },
  result: {
    content: "The file C:\\scratch\\C03\\notes.txt has been updated successfully.",
    isError: false,
    meta: { structuredPatch: [{ oldStart: 1, newStart: 1, lines: [" alpha", "-old value", "+new value", " gamma"] }] },
  },
};
// C33: the harness refused a standalone sleep.
const blockedSleep = {
  type: "tool_use" as const,
  toolUseId: "b1",
  toolName: "Bash",
  input: { command: "sleep 30" },
  result: { content: "Blocked: standalone sleep 30. To wait for a condition, use Monitor with an until-loop.", isError: true },
};
const echo = (id: string) => ({ type: "tool_use" as const, toolUseId: id, toolName: "Bash", input: { command: `echo ${id}` }, result: { content: id, isError: false } });

const turn = (blocks: unknown[], reply: string): RenderedMessage[] => [
  { id: "u1", role: "user", contentBlocks: [{ type: "text", text: "do it" }], timestamp: 100, finalized: true },
  { id: "a1", role: "assistant", contentBlocks: blocks as never, timestamp: 110, finalized: true },
  { id: "a1r", role: "assistant", contentBlocks: [{ type: "text", text: reply }], timestamp: 120, finalized: true },
];

beforeEach(() => {
  cleanup();
  window.localStorage.clear();
  __resetConversationStyleStoreForTests();
  __clearHandMemoryForTests();
  usePaneExpandStore.setState({ bySession: {} });
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const graceOver = () => act(() => void vi.advanceTimersByTime(TURN_END_GRACE_MS + 10));

/** The turn runs, then ends and stays ended past the grace - the moment B415 folds a group. */
function runThenEnd(blocks: unknown[]) {
  const msgs = turn(blocks, "I ran one Edit on notes.txt.");
  const { rerender } = render(inPane(<Messages messages={msgs} sessionId={S} turnInProgress />));
  const before = document.body.textContent ?? "";
  rerender(inPane(<Messages messages={msgs} sessionId={S} turnInProgress={false} />));
  graceOver();
  return before;
}

describe("B858a - a one-step group is its row, and nothing folds it away", () => {
  it("C03: one edit shows 'Edited notes.txt +1 -1' once, no 'Edited 1 file (+1 -1)' header, and it stays after the turn ends", () => {
    const before = runThenEnd([editNotes]);
    expect(before).toContain("notes.txt");
    expect(screen.queryByTestId("nc-group-header")).toBeNull();
    expect(document.body.textContent).not.toContain("Edited 1 file");
    const rows = screen.getAllByTestId("nc-action-row");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.textContent).toContain("notes.txt");
    expect(rows[0]!.querySelector('[data-testid="nc-row-stat"]')!.textContent).toMatch(/\+1\s+-1/);
  });

  it("C33: one refused command shows its row with the reason, no 'Ran a command · 1 error' header, and it stays", () => {
    runThenEnd([blockedSleep]);
    expect(screen.queryByTestId("nc-group-header")).toBeNull();
    expect(document.body.textContent).not.toContain("Ran a command");
    const row = screen.getByTestId("nc-action-row");
    expect(row.textContent).toContain("sleep 30");
    expect(row.textContent).toContain("Blocked: standalone sleep 30");
    expect(row.getAttribute("data-nc-error")).toBe("true");
  });

  it("two steps keep the header and still fold when the turn ends (B415)", () => {
    runThenEnd([echo("t1"), echo("t2")]);
    expect(screen.getByTestId("nc-group-header").getAttribute("aria-expanded")).toBe("false");
  });
});

// Review: a one-step group whose header does say more than its row (a failed Read: its row has no
// error stat, so "Read 1 file · 1 error" stays) folded 1.5 s after the turn, hiding the file name.
const failedRead = {
  type: "tool_use" as const,
  toolUseId: "r1",
  toolName: "Read",
  input: { file_path: "C:/scratch/C03/missing.txt" },
  result: { content: "<tool_use_error>File does not exist.</tool_use_error>", isError: true },
};
const sedEdit = { type: "tool_use" as const, toolUseId: "s1", toolName: "Bash", input: { command: "sed -i 's/old/new/' notes.txt" }, result: { content: "", isError: false } };

describe("B858a review - a group of one step never folds by itself", () => {
  it("the rule: one step stays open after its turn; two steps fold (B415)", () => {
    expect(groupDefaultOpen("done", true, false, true)).toBe(true);
    expect(groupDefaultOpen("done", true, false, false)).toBe(false);
  });

  it("a failed Read keeps its header ('1 error' says more than its row) and stays open, its file name in view", () => {
    runThenEnd([failedRead]);
    const header = screen.getByTestId("nc-group-header");
    expect(header.textContent).toMatch(/1 error/);
    expect(header.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByTestId("nc-action-row").textContent).toContain("missing.txt");
  });

  it("a single sed -i command stays open after its turn", () => {
    runThenEnd([sedEdit]);
    const header = screen.queryByTestId("nc-group-header");
    if (header) expect(header.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByTestId("nc-action-row").textContent).toContain("sed -i");
  });

  it("a one-step row he opened is still open when it scrolls away and back (remembered under the group's id)", () => {
    const item: GroupItem = { kind: "tool", msgId: "a1", block: editNotes } as GroupItem;
    const first = render(inPane(<NewActionGroup items={[item]} groupId="g-edit" settled />));
    fireEvent.click(screen.getByTestId("nc-action-row").querySelector("button")!);
    expect(screen.getByTestId("nc-action-row").querySelector("button")!.getAttribute("aria-expanded")).toBe("true");
    first.unmount();
    render(inPane(<NewActionGroup items={[item]} groupId="g-edit" settled />));
    expect(screen.getByTestId("nc-action-row").querySelector("button")!.getAttribute("aria-expanded")).toBe("true");
  });
});

describe("headerRepeatsRow - the header goes only when the row says the same", () => {
  const item = (block: unknown): GroupItem => ({ kind: "tool", msgId: "m", block } as GroupItem);
  const repeats = (block: unknown) => headerRepeatsRow(buildGroupHeader([item(block)]), block as never);

  it("one edit's (+a -r) and one failed command's error are the row's own stat", () => {
    expect(repeats(editNotes)).toBe(true);
    expect(repeats(blockedSleep)).toBe(true);
    expect(repeats(echo("t1"))).toBe(true);
  });

  it("a header diff the row does not show keeps the header", () => {
    const header = buildGroupHeader([item(editNotes)]);
    const other = { ...header, phrases: [{ ...header.phrases[0]!, diff: { added: 5, removed: 1 } }] };
    expect(headerRepeatsRow(other, editNotes as never)).toBe(false);
  });

  it("a failed call whose row carries no error stat keeps the '1 error' header", () => {
    const failedRead = { type: "tool_use", toolUseId: "r1", toolName: "Read", input: { file_path: "/x.txt" }, result: { content: "no such file", isError: true } };
    expect(repeats(failedRead)).toBe(false);
  });
});

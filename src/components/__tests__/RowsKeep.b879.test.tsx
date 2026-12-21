// @vitest-environment jsdom
//
// B879 B885 (code review 2026-12-21). B879: the diff of a turn's first edit, opened by hand, closed when
// the second step came: one step is a bare row, two are a group's rows, so the row was mounted anew.
// B885: a parked picture without words had no text to click, and in a narrow pane only that click
// brings Send now / Edit / Remove (drawn in the gate: 91-c2-wait-list-narrow-picture).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NewActionGroup } from "@/components/conversation/NewConversation";
import { PaneSessionContext } from "@/components/claude/pane-session-context";
import { renderWaitingRoom } from "@/components/pane-input/WaitingRoom";
import { __resetConversationStyleStoreForTests } from "@/stores/conversationStyleStore";
import { __clearHandMemoryForTests, usePaneExpandStore } from "@/stores/paneExpandStore";
import type { GroupItem } from "@/lib/action-grouping";

const edit = (id: string, file: string): GroupItem =>
  ({
    kind: "tool",
    msgId: "a1",
    block: {
      type: "tool_use",
      toolUseId: id,
      toolName: "Edit",
      input: { file_path: `/repo/${file}`, old_string: "old", new_string: "new" },
      result: { content: "updated", isError: false, meta: { structuredPatch: [{ oldStart: 1, newStart: 1, lines: ["-old", "+new"] }] } },
    },
  }) as GroupItem;
const group = (items: GroupItem[]) => (
  <PaneSessionContext.Provider value="s-b879">
    <NewActionGroup items={items} groupId="g1" settled={false} />
  </PaneSessionContext.Provider>
);
const opened = () => screen.getAllByTestId("nc-action-row").map((r) => r.querySelector("button")!.getAttribute("aria-expanded"));

beforeEach(() => {
  __resetConversationStyleStoreForTests();
  __clearHandMemoryForTests();
  usePaneExpandStore.setState({ bySession: {} });
});
afterEach(() => cleanup());

describe("B879: an opened diff", () => {
  it("stays open when the next step joins its group, and the next one starts closed", () => {
    const { rerender } = render(group([edit("e1", "a.txt")]));
    expect(screen.queryByTestId("nc-group-header")).toBeNull();
    fireEvent.click(screen.getByTestId("nc-action-row").querySelector("button")!);
    expect(opened()).toEqual(["true"]);
    rerender(group([edit("e1", "a.txt"), edit("e2", "b.txt")]));
    expect(screen.getByTestId("nc-group-header")).toBeTruthy();
    expect(opened()).toEqual(["true", "false"]);
  });
});

describe("B885: a parked picture without words", () => {
  it("has a word to click, and the click opens the row", () => {
    const parked = [{ id: "p1", text: "", attachments: [{ path: "/repo/shot.png", name: "shot.png" }], parkedAt: 1 }];
    const no = () => {};
    render(<>{renderWaitingRoom({ canSend: true, tab: { tabId: "t" }, parked, setParked: no, roomKey: "k", roomOpen: true, setRoomOpen: no, sendParked: no, setText: no, inputRef: { current: null }, slot: null } as never)}</>);
    const text = screen.getByTestId("tray-item-text");
    expect(text.textContent).toBe("(attachment)");
    fireEvent.click(text);
    expect(screen.getByTestId("waiting-room-item").getAttribute("data-full")).toBe("1");
    expect(screen.getByTestId("waiting-room-send")).toBeTruthy();
  });
});

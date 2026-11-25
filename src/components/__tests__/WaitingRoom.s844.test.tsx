// @vitest-environment jsdom
//
// T1756 / L13 point 2 — the waiting room IN THE COMPOSER.
//
// FAILS BEFORE: the composer had no park shortcut, no Park button and no waiting room at all -
// Cmd+Shift+Enter fell through to the broadcast branch, and a thought could only be sent or lost.
//
// His case (s843 19:10): the agent is mid-answer or a question card is up, a thought arrives, and
// he wants to keep it without interrupting. So: parking works in both composer states, sending
// never happens by itself, and the room survives a restart because it is keyed by session id.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, act } from "@testing-library/react";

const writeSession = vi.fn().mockResolvedValue(undefined);
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue([]) }));
vi.mock("@/lib/tauri", async (orig) => {
  const actual = await orig<typeof import("@/lib/tauri")>();
  return { ...actual, writeSession: (...a: unknown[]) => writeSession(...a) };
});

import { PaneInput } from "../pane-input/PaneInput";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import { __resetComposerStore } from "@/stores/composerStore";
import { readWaitingRoom } from "@/lib/waiting-room";
import type { Tab } from "@/stores/tabsStore";

const tab: Tab = {
  tabId: "tab-1",
  agentId: "worker",
  label: "worker",
  status: "ready",
  overrides: {},
  session: { session_id: "s1", working_dir: "/w", agent_id: "worker" } as Tab["session"],
};

const type = (value: string) => {
  const box = screen.getByRole("textbox");
  fireEvent.change(box, { target: { value } });
  return box;
};

beforeEach(() => {
  window.localStorage.clear();
  writeSession.mockClear();
  usePaneActivityStore.setState({ byTab: {}, menuOpenByTab: {} });
  __resetComposerStore();
});
afterEach(cleanup);

describe("parking a thought (T1756)", () => {
  it("THE CASE: Cmd+Shift+Enter parks the text - the field empties and NOTHING is sent", () => {
    render(<PaneInput tab={tab} />);
    const box = type("a thought for later");
    fireEvent.keyDown(box, { key: "Enter", metaKey: true, shiftKey: true });
    expect((box as HTMLTextAreaElement).value).toBe("");
    expect(writeSession).not.toHaveBeenCalled();
    // owner pick D (2026-11-20): no count chip - the row itself, led by the pause mark
    expect(screen.queryByTestId("waiting-room-chip")).toBeNull();
    expect(screen.getByTestId("waiting-room-item").textContent).toContain("a thought for later");
    expect(screen.getByLabelText("Parked")).toBeTruthy();
    expect(readWaitingRoom("s1").map((i) => i.text)).toEqual(["a thought for later"]);
  });

  // B155 (A4): Park is a row of the send button's menu, which never opens on an empty composer.
  it("the send menu's Park does the same thing, and the menu stays shut on an empty field", () => {
    render(<PaneInput tab={tab} />);
    fireEvent.contextMenu(screen.getByTestId("composer-send"));
    expect(screen.queryByTestId("park-button")).toBeNull();
    type("second thought");
    fireEvent.contextMenu(screen.getByTestId("composer-send"));
    fireEvent.click(screen.getByTestId("park-button"));
    expect(readWaitingRoom("s1")).toHaveLength(1);
    expect(writeSession).not.toHaveBeenCalled();
  });

  // B197 (both platforms): jsdom's navigator is not a Mac, so this is the Windows / Linux key.
  it("Alt+Shift+Enter parks on Windows / Linux - the field empties and nothing is sent", () => {
    render(<PaneInput tab={tab} />);
    const box = type("a thought on the PC");
    fireEvent.keyDown(box, { key: "Enter", altKey: true, shiftKey: true });
    expect((box as HTMLTextAreaElement).value).toBe("");
    expect(writeSession).not.toHaveBeenCalled();
    expect(readWaitingRoom("s1").map((i) => i.text)).toEqual(["a thought on the PC"]);
  });

  it("Ctrl+Shift+Enter still BROADCASTS - the two bindings are not the same keystroke", () => {
    render(<PaneInput tab={tab} />);
    const box = type("not a parked thought");
    fireEvent.keyDown(box, { key: "Enter", ctrlKey: true, shiftKey: true });
    expect(readWaitingRoom("s1")).toHaveLength(0);
  });

  it("the room lists newest first and one click sends a parked message as a typed one", async () => {
    render(<PaneInput tab={tab} />);
    const box = type("older");
    fireEvent.keyDown(box, { key: "Enter", metaKey: true, shiftKey: true });
    fireEvent.change(box, { target: { value: "newer" } });
    fireEvent.keyDown(box, { key: "Enter", metaKey: true, shiftKey: true });
    const rows = screen.getAllByTestId("waiting-room-item");
    expect(rows[0]!.textContent).toContain("newer");
    expect(rows[1]!.textContent).toContain("older");

    fireEvent.click(screen.getAllByTestId("waiting-room-send")[0]!);
    await vi.waitFor(() => expect(writeSession).toHaveBeenCalledWith("s1", "newer"));
    expect(readWaitingRoom("s1").map((i) => i.text)).toEqual(["older"]);
  });

  it("Edit returns the text to the composer (and out of the room); Delete just drops it", () => {
    render(<PaneInput tab={tab} />);
    const box = type("to edit");
    fireEvent.keyDown(box, { key: "Enter", metaKey: true, shiftKey: true });
    fireEvent.click(screen.getByTestId("waiting-room-edit"));
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("to edit");
    expect(readWaitingRoom("s1")).toHaveLength(0);

    fireEvent.change(screen.getByRole("textbox"), { target: { value: "to drop" } });
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter", metaKey: true, shiftKey: true });
    fireEvent.click(screen.getByTestId("waiting-room-delete"));
    expect(readWaitingRoom("s1")).toHaveLength(0);
    expect(screen.queryByTestId("waiting-room")).toBeNull();
    expect(writeSession).not.toHaveBeenCalled();
  });

  it("a restart restores the room: a fresh mount of the same session shows the chip", () => {
    render(<PaneInput tab={tab} />);
    const box = type("survives the restart");
    fireEvent.keyDown(box, { key: "Enter", metaKey: true, shiftKey: true });
    cleanup();
    render(<PaneInput tab={{ ...tab, tabId: "tab-after-resume" }} />);
    expect(screen.getByTestId("waiting-room-item").textContent).toContain("survives the restart");
  });

  it("owner pick D: from three parked messages the rows fold behind one 'N parked' row", () => {
    render(<PaneInput tab={tab} />);
    const box = type("one");
    for (const t of ["one", "two", "three"]) {
      fireEvent.change(box, { target: { value: t } });
      fireEvent.keyDown(box, { key: "Enter", metaKey: true, shiftKey: true });
    }
    const fold = screen.getByTestId("waiting-room-chip");
    expect(fold.textContent).toContain("3 parked");
    const shown = screen.queryAllByTestId("waiting-room-item").length;
    fireEvent.click(fold);
    expect(screen.queryAllByTestId("waiting-room-item").length).toBe(shown === 3 ? 0 : 3);
  });

  it("while a question card is open, parking still works and the room's Send is held back", () => {
    render(<PaneInput tab={tab} />);
    const box = type("thought during a question");
    act(() => usePaneActivityStore.getState().setMenuOpen("tab-1", true));
    // The lock replaces the field; the draft it hid is still parkable.
    expect(screen.queryByRole("textbox")).toBeNull();
    fireEvent.click(screen.getByTestId("park-button-locked"));
    expect(readWaitingRoom("s1").map((i) => i.text)).toEqual(["thought during a question"]);
    // parking opens the list, so the row is already on screen
    const send = screen.getAllByTestId("waiting-room-send")[0]! as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    expect(writeSession).not.toHaveBeenCalled();
    expect(box).toBeTruthy();
  });
});

// R01 (review 2026-09-29): the room entry was removed BEFORE the send ran, so a send that was
// refused lost the text. With a question open the room's Send is disabled (above); the refusal a
// user can still reach is a pane with no session (its room is keyed by the tab).
describe("R01 - a parked message leaves the room only once it is sent", () => {
  it("a refused send keeps the parked message", async () => {
    const noSession: Tab = { ...tab, tabId: "tab-nosession", session: undefined as unknown as Tab["session"] };
    render(<PaneInput tab={noSession} />);
    const box = type("do not lose me");
    fireEvent.keyDown(box, { key: "Enter", metaKey: true, shiftKey: true });
    expect(readWaitingRoom("tab-nosession")).toHaveLength(1); // no session: the room is keyed by the tab
    await act(async () => {
      fireEvent.click(screen.getAllByTestId("waiting-room-send")[0]!);
    });
    expect(writeSession).not.toHaveBeenCalled();
    expect(readWaitingRoom("tab-nosession").map((i) => i.text)).toEqual(["do not lose me"]);
  });
});

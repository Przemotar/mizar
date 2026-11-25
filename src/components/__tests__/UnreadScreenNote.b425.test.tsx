// @vitest-environment jsdom
//
// B425: the pane's note for a prompt no reader recognised (a newer Claude Code) - drawn from the
// store, one click to the session's terminal, gone when the store clears it.

import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup, fireEvent, act } from "@testing-library/react";

const openSessionTerminal = vi.fn((_sid: string) => Promise.resolve());
vi.mock("@/lib/open-session-terminal", () => ({ openSessionTerminal: (sid: string) => openSessionTerminal(sid) }));

import { UnreadScreenNote } from "../stream-view/UnreadScreenNote";
import { useUnreadScreenStore } from "@/stores/unreadScreenStore";
import { PtyAuqPrompt } from "../prompts/PtyAuqPrompt";
import type { AuqMenu } from "@/lib/pty-auq";

afterEach(() => {
  cleanup();
  useUnreadScreenStore.getState().clearSession("s-alpha");
  openSessionTerminal.mockClear();
});

describe("B425 UnreadScreenNote", () => {
  it("draws nothing without a note", () => {
    const { queryByTestId } = render(<UnreadScreenNote sessionId="s-alpha" />);
    expect(queryByTestId("unread-screen-note")).toBeNull();
  });

  it("names the versions and opens this session's terminal; clears with the store", () => {
    const { getByTestId, queryByTestId } = render(<UnreadScreenNote sessionId="s-alpha" />);
    act(() => useUnreadScreenStore.getState().setNote("s-alpha", { installed: "2.1.330", tested: "2.1.316" }));
    expect(getByTestId("unread-screen-note").textContent).toContain("version 2.1.330, newer than the tested 2.1.316");
    fireEvent.click(getByTestId("unread-screen-show-terminal"));
    expect(openSessionTerminal).toHaveBeenCalledWith("s-alpha");
    act(() => useUnreadScreenStore.getState().setNote("s-alpha", null));
    expect(queryByTestId("unread-screen-note")).toBeNull();
  });

  it("another session's note is not this pane's", () => {
    act(() => useUnreadScreenStore.getState().setNote("s-beta", { installed: "2.1.330", tested: "2.1.316" }));
    const { queryByTestId } = render(<UnreadScreenNote sessionId="s-alpha" />);
    expect(queryByTestId("unread-screen-note")).toBeNull();
    useUnreadScreenStore.getState().clearSession("s-beta");
  });
});

describe("B425 the unknown-menu card's way to the terminal", () => {
  const menu: AuqMenu = { header: "Ready to submit your answers?" + String.fromCharCode(10) + "  2. Cancel", options: [], tabTitles: null, multiSelect: false, source: "unreadable" };
  const noop = () => {};

  // B585 (20): one excerpt of the screen (the message above the menu joins the box, never a second
  // copy) and a foot that says where to answer, beside the button - no key hints for keys it never sends.
  it("with the session's terminal: one click, one excerpt, the foot says where to answer", () => {
    const show = vi.fn();
    const withMessage: AuqMenu = { ...menu, pendingText: "Here are your answers." };
    const { getByTestId, queryByTestId, getAllByText } = render(
      <PtyAuqPrompt menu={withMessage} onSelect={noop} onSubmitText={noop} onSubmit={noop} onShowTerminal={show} />,
    );
    expect(getByTestId("pty-auq-keys").textContent).toBe("Answer it in the terminal");
    expect(queryByTestId("pty-auq-pending-text")).toBeNull();
    expect(getByTestId("pty-auq-context").textContent).toContain("Here are your answers.");
    expect(getAllByText(/Ready to submit your answers\?/)).toHaveLength(1);
    fireEvent.click(getByTestId("pty-auq-show-terminal"));
    expect(show).toHaveBeenCalledTimes(1);
  });

  // B585 review (10): a message is left out of the box only when ALL of it is already in the block.
  it("a message whose last row alone is in the block is still shown whole", () => {
    const msg = "Delete the old builds now?\nReady to submit your answers?";
    const { getByTestId } = render(<PtyAuqPrompt menu={{ ...menu, pendingText: msg }} onSelect={noop} onSubmitText={noop} onSubmit={noop} />);
    expect(getByTestId("pty-auq-context").textContent).toContain("Delete the old builds now?");
  });

  it("without one (no session id): it names the pane menu's Terminal and promises no button", () => {
    const { getByTestId, queryByTestId } = render(<PtyAuqPrompt menu={menu} onSelect={noop} onSubmitText={noop} onSubmit={noop} />);
    expect(getByTestId("pty-auq-keys").textContent).toContain("Answer it in the terminal (the pane's ⋯ menu > Terminal)");
    expect(queryByTestId("pty-auq-show-terminal")).toBeNull();
  });
});

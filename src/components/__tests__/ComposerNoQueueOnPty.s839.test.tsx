// @vitest-environment jsdom
//
// s839 point 9 (owner, 15:07) — "I had a message stuck in the queue again - was that not
// fixed yet?"
//
// MEASURED, from his own launcher log for 2026-09-15: nine
// `operator forced the send past the readiness gate` lines and NOT ONE
// `write_session refused` / `prompt not detected, sent after quiet period`. The backend readiness
// gate never refused anything all day — what held his text was the composer's own busy branch,
// where `derivePaneState` calls a pane busy for up to ten minutes of an unfinished turn (an agent
// session's normal turn length).
//
// The fix is the one the owner asked for in s836 ("a composer without a queue"): on the PTY
// transport a mid-turn message is WRITTEN, because Claude Code queues a message typed mid-turn
// itself. s841 point 8 finished the job - the backend gate and the launcher queue are gone, and
// the one thing the hold really protected (a CR landing on a question menu) is now a VISIBLE
// REFUSAL read from the pane's live screen. See the last describe block.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, act } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue([]) }));
const writeSession = vi.fn(async (_sessionId: string, _data: string) => {});
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  writeSession: (sessionId: string, data: string) => writeSession(sessionId, data),
}));

import { PaneInput } from "../pane-input/PaneInput";
import { useQueueStore } from "@/stores/queueStore";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import type { Tab } from "@/stores/tabsStore";
import { turnSignal } from "@/components/stream-view/pane-machine";

const SESSION = { session_id: "s1", working_dir: "/w", agent_id: "worker" } as Tab["session"];
const tabWith = (overrides: Tab["overrides"]): Tab => ({
  tabId: "tab-1",
  agentId: "worker",
  label: "worker",
  status: "ready",
  overrides,
  session: SESSION,
});

/** A turn in progress: the pane reads busy, which is the state that used to hold his message. */
const makeBusy = () => turnSignal("tab-1", { kind: "heartbeat", now: Date.now() });

const send = (text: string) => {
  const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
  fireEvent.change(textarea, { target: { value: text } });
  fireEvent.keyDown(textarea, { key: "Enter" });
};

beforeEach(() => {
  useQueueStore.setState({ byTab: {} });
  usePaneActivityStore.setState({ byTab: {}, menuOpenByTab: {} });
  writeSession.mockClear();
});
afterEach(cleanup);

// T1776 (owner s847 08:37 + ruling 08:59) REVERSES THE DEFAULT of this block, on his own
// measurement: Claude Code does queue a mid-turn message itself, but it surfaces it to the model
// ALONGSIDE the next tool result - inside the running turn - which is what he does not want.
// So while a turn runs the default is QUEUE, and the straight-through send is the OVERRIDE
// (Shift+Enter, or an agent whose default is send-now). What s839 fixed stays fixed: nothing is
// HELD BY A GATE any more - the hold is the maintainer's choice and he can always spend it.
// s850 (owner 17:17, "switch to sending at once"): the default flipped back to SEND-NOW; Shift+Enter now holds.
describe("a message typed while a PTY session is working", () => {
  it("THE CASE (s850 reversal of s847): the default sends mid-turn, as Claude Code itself does", () => {
    render(<PaneInput tab={tabWith({})} />);
    makeBusy();
    send("carry on");
    expect(useQueueStore.getState().get("tab-1")).toHaveLength(0);
    expect(writeSession).toHaveBeenCalledWith("s1", "carry on");
  });

  // T1875 (owner ruling s851): the override moved from Shift+Enter to Alt+Enter.
  it("Alt+Enter is the override: it holds the message for the next turn", () => {
    render(<PaneInput tab={tabWith({})} />);
    makeBusy();
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "carry on" } });
    fireEvent.keyDown(textarea, { key: "Enter", altKey: true });
    expect(useQueueStore.getState().get("tab-1")).toHaveLength(1);
    expect(writeSession).not.toHaveBeenCalled();
  });

  it("Shift+Enter is a new line even while a turn runs - it neither sends nor holds", () => {
    render(<PaneInput tab={tabWith({})} />);
    makeBusy();
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "carry on" } });
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: true });
    expect(useQueueStore.getState().get("tab-1")).toHaveLength(0);
    expect(writeSession).not.toHaveBeenCalled();
  });

  it("with NO turn running nothing is held back - the composer sends, as always", () => {
    render(<PaneInput tab={tabWith({})} />);
    send("nothing is running");
    expect(useQueueStore.getState().get("tab-1")).toHaveLength(0);
    expect(writeSession).toHaveBeenCalledTimes(1);
  });
});

describe("what did NOT change", () => {
  it("s841 point 8: a failed write is NOT queued any more - the reason goes on the screen", async () => {
    // The backend's only remaining refusal is physical (no PTY for this session). There is nothing
    // to retry silently, so the composer surfaces it (lc-local-send-failed) and keeps no copy.
    writeSession.mockRejectedValueOnce("session not started: no PTY for this session");
    const failures: string[] = [];
    const onFail = (e: Event) =>
      failures.push(String((e as CustomEvent<{ error: string }>).detail.error));
    window.addEventListener("lc-local-send-failed", onFail);
    render(<PaneInput tab={tabWith({})} />);
    // T1776: with a turn running the default now HOLDS the message, so the failing write this
    // case is about needs the send to actually happen - an idle pane, or the Shift+Enter override.
    send("into a dead pty");
    await vi.waitFor(() => expect(failures).toHaveLength(1));
    window.removeEventListener("lc-local-send-failed", onFail);
    expect(failures[0]).toContain("session not started");
    expect(useQueueStore.getState().get("tab-1")).toHaveLength(0);
  });
});

// s841 point 8 (owner obs 21) - the one screen a send must not land on.
//
// MEASURED live on claude 2.1.272 (2026-09-15 21:3x, a real Haiku session at 61x17): with an
// AskUserQuestion menu on screen, a bracketed-paste of text changes NOTHING on the screen (the CLI
// ignores it), and the CR that follows it CONFIRMS the highlighted option - the transcript then
// reads "User answered Claude's questions: ... -> Option A". So the launcher refuses, visibly, and
// keeps his text where he can still use it.
// L12 point 5 (owner, s843 19:10) UPDATES THIS SURFACE. The refusal bar these two cases were
// written for is no longer reachable by typing: while a menu is open the composer IS the question
// card (Claude Code's TUI does the same), so there is no input box to type into and no CR to
// refuse. The send path's guard stays where it was - it also covers the programmatic senders
// (queue drain, broadcast) - and what these cases now pin is the owner's actual ask: his text is
// never sent into a menu, and it is still there when the question is answered.
describe("a send while a question menu is open", () => {
  it("THE CASE: the composer offers no input box at all, so nothing can reach the PTY", () => {
    render(<PaneInput tab={tabWith({})} />);
    act(() => usePaneActivityStore.getState().setMenuOpen("tab-1", true));
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByTestId("composer-question-lock")).toBeTruthy();
    expect(writeSession).not.toHaveBeenCalled();
    expect(useQueueStore.getState().get("tab-1")).toHaveLength(0);
  });

  it("text typed BEFORE the question survives it, and goes out once it is answered", () => {
    render(<PaneInput tab={tabWith({})} />);
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "A, install tmux" } });
    act(() => usePaneActivityStore.getState().setMenuOpen("tab-1", true));
    // B911: with words in it the box stays, and nothing goes to the menu by itself
    const kept = screen.getByRole("textbox") as HTMLTextAreaElement;
    expect(kept.value).toBe("A, install tmux");
    expect(kept.placeholder).toBe("Add something for later");
    expect(writeSession).not.toHaveBeenCalled();
    act(() => usePaneActivityStore.getState().setMenuOpen("tab-1", false));
    const back = screen.getByRole("textbox") as HTMLTextAreaElement;
    expect(back.value).toBe("A, install tmux");
    fireEvent.keyDown(back, { key: "Enter" });
    expect(writeSession).toHaveBeenCalledWith("s1", "A, install tmux");
  });

  it("B911: sent while the question is up, the message waits in the queue and writes nothing", async () => {
    render(<PaneInput tab={tabWith({})} />);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "after the answer" } });
    act(() => usePaneActivityStore.getState().setMenuOpen("tab-1", true));
    await act(async () => {
      fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    });
    expect(useQueueStore.getState().get("tab-1").map((q) => q.text)).toEqual(["after the answer"]);
    expect(writeSession).not.toHaveBeenCalled();
  });
});

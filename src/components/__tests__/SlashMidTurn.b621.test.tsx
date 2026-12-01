// @vitest-environment jsdom
//
// B621 (run task 17): a slash command typed while a turn runs never steers it. MEASURED on 2.1.332:
// Claude Code queues a `/context` sent mid-turn and runs it after the turn; Mizar holds it the same
// way (Enter or Alt+Enter), and at the turn's end the pane's drain hands it to the composer, whose own
// send path runs it (Mizar's handling of the command, its bubble). A plain message still goes at once.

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
import { sendThroughComposer as runHeldCommand } from "@/lib/composer-send";
import { slashWaitsForTurnEnd } from "@/lib/send-mode";
import type { QueueItem } from "@/stores/queueStore";

const held = (text: string): QueueItem => ({ id: `q-${text}`, text, queuedAt: "", sessionId: "s1" });

const SESSION = { session_id: "s1", working_dir: "/w", agent_id: "worker" } as Tab["session"];
const tab: Tab = { tabId: "tab-1", agentId: "worker", label: "worker", status: "ready", overrides: {}, session: SESSION };
const makeBusy = () => turnSignal("tab-1", { kind: "heartbeat", now: Date.now() });

const type = (text: string, alt = false) => {
  const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
  fireEvent.change(textarea, { target: { value: text } });
  fireEvent.keyDown(textarea, { key: "Enter", altKey: alt });
};

beforeEach(() => {
  useQueueStore.setState({ byTab: {} });
  usePaneActivityStore.setState({ byTab: {}, menuOpenByTab: {} });
  writeSession.mockClear();
});
afterEach(cleanup);

describe("B621 - a slash command mid-turn", () => {
  it("Enter holds it in Mizar's queue; nothing reaches the session during the turn", () => {
    render(<PaneInput tab={tab} />);
    makeBusy();
    type("/compact");
    expect(useQueueStore.getState().get("tab-1").map((q) => q.text)).toEqual(["/compact"]);
    expect(writeSession).not.toHaveBeenCalled();
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("");
  });

  it("Alt+Enter holds it too (a command never goes in now)", () => {
    render(<PaneInput tab={tab} />);
    makeBusy();
    type("/context", true);
    expect(useQueueStore.getState().get("tab-1")).toHaveLength(1);
    expect(writeSession).not.toHaveBeenCalled();
  });

  it("a plain message still goes to Claude Code at once (the key is unchanged)", () => {
    render(<PaneInput tab={tab} />);
    makeBusy();
    type("carry on");
    expect(useQueueStore.getState().get("tab-1")).toHaveLength(0);
    expect(writeSession).toHaveBeenCalledWith("s1", "carry on");
  });

  it("with no turn running a command goes at once", () => {
    render(<PaneInput tab={tab} />);
    type("/compact");
    expect(useQueueStore.getState().get("tab-1")).toHaveLength(0);
    return vi.waitFor(() => expect(writeSession).toHaveBeenCalledWith("s1", "/compact"));
  });

  it("at the turn's end the drain hands it to this pane's composer, which sends it and wakes the drain", async () => {
    render(<PaneInput tab={tab} />);
    const done = vi.fn();
    let handled = false;
    act(() => {
      handled = runHeldCommand("tab-1", held("/compact"), done);
    });
    expect(handled).toBe(true);
    await vi.waitFor(() => expect(writeSession).toHaveBeenCalledWith("s1", "/compact"));
    await vi.waitFor(() => expect(done).toHaveBeenCalled());
  });

  it("another pane's composer does not take it", () => {
    render(<PaneInput tab={tab} />);
    expect(runHeldCommand("tab-2", held("/compact"))).toBe(false);
  });

  it("in a subagent's view the composer leaves it to the drain (the box's words are for the subagent)", () => {
    render(<PaneInput tab={tab} relayTo={{ agentId: "a1", label: "explorer" } as never} />);
    expect(runHeldCommand("tab-1", held("/compact"))).toBe(false);
  });

  it("a failed write puts it back at the head of the queue, not lost", async () => {
    writeSession.mockRejectedValueOnce(new Error("os error 232"));
    render(<PaneInput tab={tab} />);
    act(() => void runHeldCommand("tab-1", held("/clear")));
    await vi.waitFor(() => expect(useQueueStore.getState().get("tab-1").map((q) => q.text)).toEqual(["/clear"]));
  });

  it("a message that starts with a word the session has no command for is a message", () => {
    expect(slashWaitsForTurnEnd("/tmp is full", (n) => n === "compact")).toBe(false);
    expect(slashWaitsForTurnEnd("/compact", (n) => n === "compact")).toBe(true);
  });
});

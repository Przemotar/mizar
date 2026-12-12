// @vitest-environment jsdom
//
// B853: the sends around one Claude Code has not shown yet. QA re-run C42: a second send made
// before Claude Code showed the first goes the mid-turn way (the tray), as before B853 - sent as a
// plain bubble it was drawn above the first reply for good. Once Claude Code works, a send joins
// its turn as before.

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue([]) }));
const writeSession = vi.fn(async (_sessionId: string, _data: string) => {});
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  writeSession: (sessionId: string, data: string) => writeSession(sessionId, data),
}));

import { PaneInput } from "../pane-input/PaneInput";
import { useQueueStore } from "@/stores/queueStore";
import { derivePaneState, usePaneActivityStore } from "@/stores/paneActivityStore";
import type { Tab } from "@/stores/tabsStore";
import { turnSignal } from "@/components/stream-view/pane-machine";

const TAB: Tab = {
  tabId: "tab-853",
  agentId: "worker",
  label: "worker",
  status: "ready",
  overrides: {},
  session: { session_id: "s853", working_dir: "/w", agent_id: "worker" } as Tab["session"],
};

const send = (text: string) => {
  const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
  fireEvent.change(textarea, { target: { value: text } });
  fireEvent.keyDown(textarea, { key: "Enter" });
};

// the pane's side of a send (use-stream-listeners onLocalUserMsg): the local echo opens the turn
const midTurns: boolean[] = [];
const onLocal = (e: Event) => {
  const d = (e as CustomEvent<{ sessionId: string; midTurn?: boolean; msgId?: string }>).detail;
  midTurns.push(Boolean(d.midTurn));
  turnSignal(TAB.tabId, { kind: "localSend", now: Date.now(), msgId: d.msgId, midTurn: Boolean(d.midTurn) });
};

beforeEach(() => {
  useQueueStore.setState({ byTab: {} });
  usePaneActivityStore.setState({ byTab: {}, menuOpenByTab: {} });
  writeSession.mockClear();
  midTurns.length = 0;
  window.addEventListener("lc-local-user-msg", onLocal);
});
afterEach(() => {
  window.removeEventListener("lc-local-user-msg", onLocal);
  cleanup();
});

describe("B853 a send before Claude Code's first sign", () => {
  it("QA re-run C42: a second send while the first is unconfirmed goes the mid-turn way (the tray)", () => {
    render(<PaneInput tab={TAB} />);
    send("first");
    expect(usePaneActivityStore.getState().byTab[TAB.tabId]?.sendUnconfirmed).toBe(true);
    send("second");
    // written as Claude Code's own mid-turn queue takes it; its bubble waits in the tray
    expect(midTurns).toEqual([false, true]);
    expect(writeSession).toHaveBeenCalledTimes(2);
    // it joins the first send's turn: the pane still reads the send as unconfirmed, not working
    const a = usePaneActivityStore.getState().byTab[TAB.tabId];
    expect(a?.sendUnconfirmed).toBe(true);
    expect(derivePaneState("ready", a, Date.now())).toBe("ready");
  });

  it("once Claude Code's spinner is on screen, the next send joins the running turn", () => {
    render(<PaneInput tab={TAB} />);
    send("first");
    turnSignal(TAB.tabId, {
      kind: "screenStatus",
      status: { verb: "Crunching", detail: "1s · esc to interrupt", activity: null, activityDetail: null, tip: null },
      now: Date.now(),
    });
    expect(usePaneActivityStore.getState().byTab[TAB.tabId]?.sendUnconfirmed).toBe(false);
    send("second");
    expect(midTurns).toEqual([false, true]);
  });

  it("review: a slash command typed while the send is unconfirmed is held for the turn's end", () => {
    render(<PaneInput tab={TAB} />);
    send("first");
    send("/clear");
    expect(writeSession).toHaveBeenCalledTimes(1);
    expect(useQueueStore.getState().get(TAB.tabId).map((q) => q.text)).toEqual(["/clear"]);
  });

  it("review: a send into a turn Claude Code is running (drain, external message) keeps it busy", () => {
    render(<PaneInput tab={TAB} />);
    send("first");
    turnSignal(TAB.tabId, {
      kind: "screenStatus",
      status: { verb: "Crunching", detail: "1s · esc to interrupt", activity: null, activityDetail: null, tip: null },
      now: Date.now(),
    });
    // the held-queue drain's B811 delivery and claude:external-user-msg send no midTurn flag
    window.dispatchEvent(new CustomEvent("lc-local-user-msg", { detail: { sessionId: "s853", text: "from the tray", msgId: "q1" } }));
    const a = usePaneActivityStore.getState().byTab[TAB.tabId];
    expect(a?.sendUnconfirmed).toBe(false);
    expect(derivePaneState("ready", a, Date.now())).toBe("busy");
  });
});

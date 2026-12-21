// @vitest-environment jsdom
//
// B637 / E3 (reports 2026-11-24-1839 / 1840): a send that meets a closed pipe (os error 232) while
// the session lives re-attaches the pane and sends again, instead of ending it with "not sent". The
// pane lets go with `keep` (the ending close would stop the background session it is re-attaching
// to), a new pane opens on the same session and the message waits in its tray, which sends it once
// that pane holds the session. Any other write error, or a cancelled risk question, keeps the old way:
// "not sent", his words back in the box.

import { describe, it, expect, beforeEach, vi } from "vitest";

// sessions/write.rs LOST_TERMINAL, as the backend answers the write
const LOST =
  "the pane lost its connection to this session (Claude Code may still be running) - Resume attaches it again";

const writeSession = vi.fn();
const unfollowShared = vi.fn().mockResolvedValue(undefined);
const probeSessionLiveness = vi.fn().mockResolvedValue({ kind: "background" });
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  writeSession: (...a: unknown[]) => writeSession(...a),
  unfollowShared: (...a: unknown[]) => unfollowShared(...a),
  probeSessionLiveness: (...a: unknown[]) => probeSessionLiveness(...a),
}));
const gate = vi.fn((): { action: string; verdict?: unknown } => ({ action: "resume" }));
vi.mock("@/lib/resume-gate", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  resumeGate: () => gate(),
}));
const choose = vi.fn().mockResolvedValue(null);
vi.mock("@/stores/confirmStore", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  chooseInApp: (...a: unknown[]) => choose(...a),
}));

import { createElement } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { makeSend } from "@/components/pane-input/send-message";
import { MidTurnTray } from "@/components/stream-view/MidTurnTray";
import { sendOrReattach } from "@/lib/lost-terminal";
import { useQueueStore } from "@/stores/queueStore";
import { useTabsStore, type Tab } from "@/stores/tabsStore";

const tab: Tab = {
  tabId: "alpha",
  agentId: "alpha",
  label: "alpha",
  status: "ready",
  overrides: {},
  session: { session_id: "s-alpha", working_dir: "/w", agent_id: "alpha" } as Tab["session"],
};

const backInBox: string[] = [];
const notSent: string[] = [];
window.addEventListener("lc-insert-prompt", (e) => backInBox.push((e as CustomEvent).detail.content));
window.addEventListener("lc-local-send-failed", (e) => notSent.push((e as CustomEvent).detail.msgId));

let closeTab: ReturnType<typeof vi.fn>;
let openTab: ReturnType<typeof vi.fn>;
vi.useFakeTimers({ toFake: ["Date"] });
beforeEach(() => {
  vi.setSystemTime(Date.now() + 61_000); // past the one-re-attach-a-minute bound of the last test
  cleanup();
  useQueueStore.setState({ byTab: {} });
  backInBox.length = 0;
  notSent.length = 0;
  writeSession.mockReset();
  unfollowShared.mockClear();
  gate.mockReturnValue({ action: "resume" });
  closeTab = vi.fn().mockResolvedValue(undefined);
  openTab = vi.fn().mockResolvedValue(undefined);
  useTabsStore.setState({ tabs: [tab], closeTab, openTab } as never);
});

async function sendFailingWith(err: string, text = "then commit it") {
  writeSession.mockRejectedValueOnce(err);
  const run = makeSend({
    tab,
    text,
    setText: () => {},
    relayTo: null,
    allCommands: [],
    setSendRefusal: () => {},
    editingRef: { current: null },
    setEditingQueued: () => {},
    setHistoryOffset: () => {},
  });
  expect(await run()).toBe(true);
  // the write's failure is handled after the send returned
  await vi.waitFor(() => expect(openTab.mock.calls.length + backInBox.length).toBeGreaterThan(0));
}

describe("E3: a send never dies on a closed pipe while the session lives", () => {
  it("the closed pipe re-attaches the pane (keep) and the message goes again from the new pane's tray", async () => {
    await sendFailingWith(LOST);
    expect(writeSession).toHaveBeenCalledTimes(1);
    expect(closeTab).toHaveBeenCalledWith("alpha", { carried: true, keep: true }); // never the close that stops it
    const [agentId, , overrides, carry] = openTab.mock.calls[0]!;
    expect(agentId).toBe("alpha");
    expect(overrides.resume_uuid).toBe("s-alpha");
    expect(carry.queued).toEqual({ text: "then commit it", sessionId: null, attachmentPaths: [] });
    expect(backInBox).toEqual([]); // nothing for him to send again by hand
    expect(unfollowShared).not.toHaveBeenCalled(); // no other window held it
  });

  it("another write error is not a lost terminal: not sent, his words back in the box, no re-attach", async () => {
    await sendFailingWith("session not found: s-alpha");
    expect(openTab).not.toHaveBeenCalled();
    expect(closeTab).not.toHaveBeenCalled();
    expect(backInBox).toEqual(["then commit it"]);
    expect(notSent).toHaveLength(1);
  });

  it("cancelled at the risk question: no re-attach, not sent, his words back in the box", async () => {
    gate.mockReturnValue({ action: "ask", verdict: { kind: "live" } });
    choose.mockResolvedValueOnce(null);
    await sendFailingWith(LOST);
    expect(openTab).not.toHaveBeenCalled();
    expect(backInBox).toEqual(["then commit it"]);
    expect(notSent).toHaveLength(1);
  });
});

describe("E3: the tray's Send now and the queue's drain on a lost terminal", () => {
  it("Send now: the pane re-attaches (keep) and the held message goes from the new pane's tray", async () => {
    writeSession.mockRejectedValueOnce(LOST);
    useQueueStore.getState().push("alpha", "and the docs too", "s-alpha");
    const props = { tabId: "alpha", sessionId: "s-alpha", ccItems: [], ccQueueOnScreen: false, onCcSendNow: () => {}, onCcEdit: () => {}, onCcRemove: () => {}, inCcQueue: () => false };
    render(createElement(MidTurnTray, props));
    fireEvent.click(screen.getByRole("button", { name: "Send now" }));
    await vi.waitFor(() => expect(openTab).toHaveBeenCalledTimes(1));
    expect(closeTab).toHaveBeenCalledWith("alpha", { carried: true, keep: true });
    expect(openTab.mock.calls[0]![3].queued).toEqual({ text: "and the docs too", sessionId: null, attachmentPaths: [], first: true });
    expect(useQueueStore.getState().byTab["alpha"] ?? []).toEqual([]); // not held twice
  });

  it("the drain's write: a lost terminal re-attaches; another error goes back to the drain's own handling", async () => {
    const failed = vi.fn();
    writeSession.mockRejectedValueOnce(LOST);
    sendOrReattach("alpha", "s-alpha", { id: "q1", text: "queued note", attachmentPaths: ["/mock/a.png"] }, failed);
    await vi.waitFor(() => expect(openTab).toHaveBeenCalledTimes(1));
    expect(openTab.mock.calls[0]![3].queued).toEqual({ text: "queued note", sessionId: null, attachmentPaths: ["/mock/a.png"], first: true });
    expect(failed).not.toHaveBeenCalled();
    // the new pane's drain meets a lost terminal again within the minute: no second re-attach, no loop
    writeSession.mockRejectedValueOnce(LOST);
    sendOrReattach("alpha", "s-alpha", { id: "q1", text: "queued note" }, failed);
    await vi.waitFor(() => expect(failed).toHaveBeenCalledTimes(1));
    expect(openTab).toHaveBeenCalledTimes(1);
    writeSession.mockRejectedValueOnce("session not found: s-alpha");
    sendOrReattach("alpha", "s-alpha", { id: "q1", text: "queued note" }, failed);
    await vi.waitFor(() => expect(failed).toHaveBeenCalledTimes(2));
  });
});

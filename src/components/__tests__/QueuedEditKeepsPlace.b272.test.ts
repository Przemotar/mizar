// @vitest-environment jsdom
//
// B272 (found by B264 O2): on the PTY transport in queue mode, an edited queued message went to the
// END of the queue - the send pushed it as a new item. Only the removed `-p` path put it back in its
// old place. FAILS BEFORE: the order read first, third, second (edited), and editingRef stayed set.

import { describe, it, expect, beforeEach, vi } from "vitest";

const writeSession = vi.fn().mockResolvedValue(undefined);
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  writeSession: (...a: unknown[]) => writeSession(...a),
}));

import { makeSend } from "@/components/pane-input/send-message";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import { useQueueStore, type QueueItem } from "@/stores/queueStore";
import { __resetComposerStore } from "@/stores/composerStore";
import { sendDefaultKey } from "@/lib/send-mode";
import type { Tab } from "@/stores/tabsStore";
import { turnSignal } from "@/components/stream-view/pane-machine";

const tab: Tab = {
  tabId: "alpha",
  agentId: "alpha",
  label: "alpha",
  status: "ready",
  overrides: {},
  session: { session_id: "s-alpha", working_dir: "/w", agent_id: "alpha" } as Tab["session"],
};

type Editing = { item: QueueItem; index: number } | null;

function sendEdited(text: string, editing: Editing) {
  const editingRef = { current: editing };
  const run = makeSend({
    tab,
    text,
    setText: () => {},
    relayTo: null,
    allCommands: [],
    setSendRefusal: () => {},
    editingRef,
    setEditingQueued: (v) => {
      editingRef.current = typeof v === "function" ? v(editingRef.current) : v;
    },
    setHistoryOffset: () => {},
  });
  return run().then((taken) => ({ taken, editingAfter: editingRef.current }));
}

const texts = () => useQueueStore.getState().get("alpha").map((q) => q.text);

beforeEach(() => {
  writeSession.mockClear();
  useQueueStore.setState({ byTab: {} });
  usePaneActivityStore.setState({ byTab: {}, menuOpenByTab: {}, startupDialogByTab: {} });
  __resetComposerStore();
  localStorage.setItem(sendDefaultKey("alpha"), "queue");
  // a turn is running: the send goes to the queue
  turnSignal("alpha", { kind: "heartbeat", now: Date.now() });
});

describe("B272 an edited queued message keeps its place", () => {
  it("three queued, the middle one edited: the order stays, with its id", async () => {
    const q = useQueueStore.getState();
    q.push("alpha", "first", "s-alpha");
    q.push("alpha", "second", "s-alpha");
    q.push("alpha", "third", "s-alpha");
    const middleId = useQueueStore.getState().get("alpha")[1]!.id;
    const taken = useQueueStore.getState().takeForEdit("alpha", middleId);
    expect(texts()).toEqual(["first", "third"]);

    const r = await sendEdited("second, edited", taken);
    expect(r.taken).toBe(true);
    expect(texts()).toEqual(["first", "second, edited", "third"]);
    expect(useQueueStore.getState().get("alpha")[1]!.id).toBe(middleId);
    // the edit is over: a later Esc must not put the old text back as well
    expect(r.editingAfter).toBeNull();
    expect(writeSession).not.toHaveBeenCalled();
  });

  it("a new message still joins the end", async () => {
    useQueueStore.getState().push("alpha", "first", "s-alpha");
    await sendEdited("a new one", null);
    expect(texts()).toEqual(["first", "a new one"]);
  });
});

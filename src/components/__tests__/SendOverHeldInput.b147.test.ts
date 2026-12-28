// @vitest-environment jsdom
//
// B147 (owner 2026-10-13, MEASURED in his transcript a73785eb): a mid-turn message was queued
// (`enqueue` 10:56:22), then Claude Code pulled its whole queue back into its input line (`popAll`
// 10:56:37). The launcher did not know that record: the bubble sat in the tray as "queued" for good,
// and the next send (10:57:08) was typed after the text in the input line - both went in as ONE
// 1058-char message.
//
// B938 (their words 28.12): text left in that line, whatever put it there, refused every message until it
// was dealt with by hand. The line is emptied before each message now (sessions/write.rs) and its words
// join the messages that wait.

import { describe, it, expect, beforeEach, vi } from "vitest";

const invoke = vi.fn().mockResolvedValue(undefined);
vi.mock("@tauri-apps/api/core", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  invoke: (...a: unknown[]) => invoke(...a),
}));

import { writeSession } from "@/lib/tauri";
import { MENU_REFUSAL, makeSend, refusalOutlived } from "@/components/pane-input/send-message";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import { PARKED_EVENT, useHeldLineStore } from "@/stores/heldLineStore";
import { useMessageDeliveryStore } from "@/stores/messageDeliveryStore";
import { readWaitingRoom } from "@/lib/waiting-room";
import { parseQueueOp, poppedQueuedIds } from "@/lib/mid-turn-queue";
import type { Tab } from "@/stores/tabsStore";
import type { RenderedMessage } from "@/lib/claude-session";

const tab: Tab = {
  tabId: "alpha",
  agentId: "alpha",
  label: "alpha",
  status: "ready",
  overrides: {},
  session: { session_id: "s-alpha", working_dir: "/w", agent_id: "alpha" } as Tab["session"],
};

function send(text: string) {
  let refusal: string | null = null;
  const run = makeSend({
    tab,
    text,
    setText: () => {},
    relayTo: null,
    allCommands: [],
    setSendRefusal: (v) => {
      refusal = typeof v === "function" ? v(refusal) : v;
    },
    editingRef: { current: null },
    setEditingQueued: () => {},
    setHistoryOffset: () => {},
  });
  return run().then((taken) => ({ taken, refusal: refusal as string | null }));
}

beforeEach(() => {
  invoke.mockClear();
  localStorage.clear();
  usePaneActivityStore.setState({ byTab: {}, menuOpenByTab: {} });
  useHeldLineStore.setState({ bySession: {} });
  useMessageDeliveryStore.setState({ byBubble: {} });
});

const sent = () => invoke.mock.calls.filter(([cmd]) => cmd === "write_session").map(([, a]) => (a as { data: string }).data);
const waiting = () => readWaitingRoom("s-alpha").map((m) => m.text);
const hold = (text: string, cut = false) => useHeldLineStore.getState().set("s-alpha", { text, cut });

describe("B938 text left in Claude Code's input line never blocks a message", () => {
  it("the message goes, and the words found there wait beside it, once", async () => {
    const seen = vi.fn();
    window.addEventListener(PARKED_EVENT, seen);
    hold("words left behind");
    const first = await send("And keep the rollback line in the commit message");
    expect(first).toEqual({ taken: true, refusal: null });
    expect(sent()).toEqual(["And keep the rollback line in the commit message"]);
    expect(waiting()).toEqual(["words left behind"]);
    expect(seen).toHaveBeenCalledTimes(1);
    await send("the next one");
    expect(waiting()).toEqual(["words left behind"]);
    window.removeEventListener(PARKED_EVENT, seen);
  });

  it("whoever writes: a command from the pane, a relay, a sign-in", async () => {
    hold("words left behind");
    await writeSession("s-alpha", "/compact");
    expect(waiting()).toEqual(["words left behind"]);
  });

  it("another session's line stays where it is", async () => {
    useHeldLineStore.getState().set("s-beta", { text: "beta's words", cut: false });
    await send("for alpha");
    expect(waiting()).toEqual([]);
    expect(useHeldLineStore.getState().bySession["s-beta"]).toBeTruthy();
  });

  it("a line the screen shows in part is kept whole: the message it was written as, files too", async () => {
    await send("an earlier one, gone in");
    await send("the first part\n\nthe second part");
    await send("look at this C:/a.png");
    const older = useMessageDeliveryStore.getState();
    older.note("s-alpha", "b1", "the first part\n\nthe second part");
    older.ageOut("b1");
    hold("the first part", true);
    await send("new");
    expect(waiting()).toEqual(["the first part\n\nthe second part"]);
    expect(useMessageDeliveryStore.getState().stateOf("b1")).toBe("unsent");

    localStorage.clear();
    hold("[Image #1] look at this");
    await send("new again");
    expect(waiting()).toEqual(["look at this C:/a.png"]);

    localStorage.clear();
    hold("[Pasted text #2 +79 lines]");
    await send("and again");
    expect(waiting()).toEqual(["new again"]); // no words to tell it by: the last one written
  });

  it("a message whose own Enter is still on its way is not kept: it goes in first", async () => {
    useMessageDeliveryStore.setState({ byBubble: { b1: { sessionId: "s-alpha", text: "just sent", state: "pending", at: 1 } as never } });
    hold("just sent");
    await send("and one more");
    expect(waiting()).toEqual([]);
  });
});

describe("B147 Claude Code's popAll record", () => {
  const FIRST = "Check the release notes before the tag, the last one listed an internal id";
  const queued = (id: string, text: string): RenderedMessage =>
    ({ id, role: "user", contentBlocks: [{ type: "text", text }], timestamp: 1, finalized: true, midTurn: "queued" }) as RenderedMessage;

  it("parses, and names the tray messages whose words it pulled back", () => {
    const op = parseQueueOp({ type: "queue-operation", operation: "popAll", content: FIRST, timestamp: "t", sessionId: "s" });
    expect(op).toEqual({ op: "popAll", text: FIRST });
    const msgs = [queued("m1", FIRST), queued("m2", "a message Claude Code still holds")];
    expect(poppedQueuedIds(msgs, FIRST)).toEqual(["m1"]);
    // Two queued messages come back as one input line.
    expect(poppedQueuedIds(msgs, `${FIRST}\n\na message Claude Code still holds`)).toEqual(["m1", "m2"]);
  });
});

describe("B202 a refusal clears with its own cause", () => {
  const live = { menuOpen: false, text: "my words" };
  it("the menu refusal follows the menu", () => {
    expect(refusalOutlived(MENU_REFUSAL, { ...live, menuOpen: true })).toBe(false);
    expect(refusalOutlived(MENU_REFUSAL, live)).toBe(true);
  });
  it("any refusal goes when the box is empty (there is no text left to keep)", () => {
    expect(refusalOutlived(MENU_REFUSAL, { menuOpen: true, text: "  " })).toBe(true);
    expect(refusalOutlived(null, live)).toBe(false);
  });
});

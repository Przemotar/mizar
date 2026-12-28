// @vitest-environment jsdom
//
// B250 M2 (owner pick 2026-10-19: "a queue until the start") and B14 (QA run C28 / C29 / C43):
// - a message typed while Claude Code still asks its start-up question (folder trust, a new MCP
//   server) waits in the tray and goes by itself once the session is ready; it was refused before,
//   or written into the question;
// - a send the backend refused said "UNKNOWN - WRITTEN, NOT CONFIRMED" next to "NOT delivered" and
//   told him to copy his text back; now the bubble says "not sent" and the words are back in the box.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const writeSession = vi.fn();
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  writeSession: (...a: unknown[]) => writeSession(...a),
}));

import { MENU_REFUSAL, makeSend } from "@/components/pane-input/send-message";
import { MidTurnTray } from "@/components/stream-view/MidTurnTray";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import { useQueueStore } from "@/stores/queueStore";
import { useMessageDeliveryStore } from "@/stores/messageDeliveryStore";
import { __resetComposerStore } from "@/stores/composerStore";
import { STARTUP_HELD_LABEL } from "@/lib/mid-turn-queue";
import type { Tab } from "@/stores/tabsStore";

const tab: Tab = {
  tabId: "alpha",
  agentId: "alpha",
  label: "alpha",
  status: "ready",
  overrides: {},
  session: { session_id: "s-alpha", working_dir: "/w", agent_id: "alpha" } as Tab["session"],
};

function send(text: string, relayTo: Parameters<typeof makeSend>[0]["relayTo"] = null) {
  let refusal: string | null = null;
  let box = text;
  const run = makeSend({
    tab,
    text,
    setText: (v) => {
      box = typeof v === "function" ? v(box) : v;
    },
    relayTo,
    allCommands: [],
    setSendRefusal: (v) => {
      refusal = typeof v === "function" ? v(refusal) : v;
    },
    editingRef: { current: null },
    setEditingQueued: () => {},
    setHistoryOffset: () => {},
  });
  return run().then((taken) => ({ taken, refusal: refusal as string | null, box }));
}

beforeEach(() => {
  writeSession.mockReset().mockResolvedValue(undefined);
  usePaneActivityStore.setState({ byTab: {}, menuOpenByTab: {}, startupDialogByTab: {} });
  useQueueStore.setState({ byTab: {} });
  __resetComposerStore();
});
afterEach(cleanup);

describe("B250 M2 a message typed during a start-up question waits for the session", () => {
  it("goes into the tray, not into the question, and the box is free again", async () => {
    usePaneActivityStore.getState().setMenuOpen("alpha", true, true);
    const r = await send("Hello, start with the README");
    expect(r.taken).toBe(true);
    expect(r.refusal).toBeNull();
    expect(r.box).toBe("");
    expect(writeSession).not.toHaveBeenCalled();
    const q = useQueueStore.getState().byTab.alpha ?? [];
    expect(q).toHaveLength(1);
    expect(q[0]).toMatchObject({ text: "Hello, start with the README", sessionId: "s-alpha", waitsForStart: true });
  });

  it("B911: during an ordinary question the message waits for the answer, never written into the menu", async () => {
    usePaneActivityStore.getState().setMenuOpen("alpha", true, false);
    const r = await send("hello");
    expect(r.taken).toBe(true);
    expect(r.box).toBe("");
    expect(writeSession).not.toHaveBeenCalled();
    const q = useQueueStore.getState().byTab.alpha ?? [];
    expect(q).toHaveLength(1);
    expect(q[0]).toMatchObject({ text: "hello" });
    expect(q[0]!.waitsForStart).toBeFalsy();
  });

  it("a message for a subagent is still refused while a menu is open (its Enter would pick an option)", async () => {
    usePaneActivityStore.getState().setMenuOpen("alpha", true, false);
    const r = await send("hello", { agentId: "a1", label: "helper" } as never);
    expect(r.taken).toBe(false);
    expect(r.refusal).toBe(MENU_REFUSAL);
    expect(writeSession).not.toHaveBeenCalled();
    expect(useQueueStore.getState().byTab.alpha ?? []).toHaveLength(0);
  });

  it("the tray names why it waits and offers no Send now (that Enter would answer the question)", () => {
    useQueueStore.getState().push("alpha", "Hello, start with the README", "s-alpha", undefined, [], true);
    render(
      <MidTurnTray
        tabId="alpha"
        sessionId="s-alpha"
        ccItems={[]}
        ccQueueOnScreen={false}
        onCcSendNow={() => {}}
        onCcEdit={() => {}}
        onCcRemove={() => {}}
        inCcQueue={() => false}
      />,
    );
    expect(screen.getByText("once started").title).toBe(STARTUP_HELD_LABEL);
    expect(screen.queryByText("Send now")).toBeNull();
    expect(screen.getByText("Edit")).toBeTruthy();
  });
});

describe("B250 B14 a local command's own record confirms its bubble", () => {
  it("the /context bubble is delivered by Claude Code's local_command record", () => {
    useMessageDeliveryStore.getState().note("s-alpha", "b-ctx", "/context");
    useMessageDeliveryStore
      .getState()
      .confirm("s-alpha", "<command-name>/context</command-name>\n<command-message>context</command-message>\n<command-args></command-args>");
    expect(useMessageDeliveryStore.getState().stateOf("b-ctx")).toBe("delivered");
  });
});

describe("B250 B14 a refused send says 'not sent' and gives the words back", () => {
  it("a start-up refusal from the backend puts the message in the start queue instead (M2)", async () => {
    writeSession.mockRejectedValue("session not started: Claude Code is waiting for an answer to its own start-up question (folder trust)");
    const inserted: string[] = [];
    const failed: { queued?: boolean }[] = [];
    const onInsert = (e: Event) => inserted.push((e as CustomEvent<{ content: string }>).detail.content);
    const onFailed = (e: Event) => failed.push((e as CustomEvent<{ queued?: boolean }>).detail);
    window.addEventListener("lc-insert-prompt", onInsert);
    window.addEventListener("lc-local-send-failed", onFailed);
    try {
      await send("Hello");
      await vi.waitFor(() => expect(failed).toHaveLength(1));
    } finally {
      window.removeEventListener("lc-insert-prompt", onInsert);
      window.removeEventListener("lc-local-send-failed", onFailed);
    }
    expect(failed[0]!.queued).toBe(true);
    expect(inserted).toEqual([]);
    expect(useQueueStore.getState().byTab.alpha?.[0]).toMatchObject({ text: "Hello", waitsForStart: true });
  });

  it("any other refusal: the text is back in the box and the failure names the bubble", async () => {
    writeSession.mockRejectedValue("no live PTY for this session");
    const inserted: string[] = [];
    const failed: { msgId?: string; queued?: boolean }[] = [];
    let msgId = "";
    const onEcho = (e: Event) => {
      msgId = (e as CustomEvent<{ msgId: string }>).detail.msgId;
    };
    const onInsert = (e: Event) => inserted.push((e as CustomEvent<{ content: string }>).detail.content);
    const onFailed = (e: Event) => failed.push((e as CustomEvent<{ msgId?: string }>).detail);
    window.addEventListener("lc-local-user-msg", onEcho);
    window.addEventListener("lc-insert-prompt", onInsert);
    window.addEventListener("lc-local-send-failed", onFailed);
    try {
      await send("Hello");
      await vi.waitFor(() => expect(failed).toHaveLength(1));
    } finally {
      window.removeEventListener("lc-local-user-msg", onEcho);
      window.removeEventListener("lc-insert-prompt", onInsert);
      window.removeEventListener("lc-local-send-failed", onFailed);
    }
    expect(inserted).toEqual(["Hello"]);
    expect(failed[0]!.msgId).toBe(msgId);
    expect(failed[0]!.queued).toBeUndefined();
    expect(useQueueStore.getState().byTab.alpha ?? []).toHaveLength(0);
  });

  it("the delivery store's refused state is final (a late confirmation of nothing cannot flip it)", () => {
    useMessageDeliveryStore.getState().note("s-alpha", "user-local-x", "Hello");
    useMessageDeliveryStore.getState().markRefused("user-local-x");
    expect(useMessageDeliveryStore.getState().stateOf("user-local-x")).toBe("refused");
  });
});

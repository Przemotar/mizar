// @vitest-environment jsdom
//
// B147 (owner 2026-10-13, MEASURED in his transcript a73785eb): a mid-turn message was queued
// (`enqueue` 10:56:22), then Claude Code pulled its whole queue back into its input line (`popAll`
// 10:56:37). The launcher did not know that record: the bubble sat in the tray as "queued" for good,
// and the next send (10:57:08) was typed after the text in the input line - both went in as ONE
// 1058-char message.
//
// FAILS BEFORE: `popAll` parsed as null, and the send wrote over a held input line.

import { describe, it, expect, beforeEach, vi } from "vitest";

const writeSession = vi.fn().mockResolvedValue(undefined);
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  writeSession: (...a: unknown[]) => writeSession(...a),
}));

import { HELD_REFUSAL, MENU_REFUSAL, makeSend, refusalOutlived } from "@/components/pane-input/send-message";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import { useComposerStore, __resetComposerStore } from "@/stores/composerStore";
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
  writeSession.mockClear();
  usePaneActivityStore.setState({ byTab: {}, menuOpenByTab: {} });
  __resetComposerStore();
});

describe("B147 a send never lands on text already in Claude Code's input line", () => {
  it("is refused while the input line holds text, and goes once it is clear", async () => {
    useComposerStore.getState().setCcInputHeld("alpha", true);
    const held = await send("And keep the rollback line in the commit message");
    expect(held.taken).toBe(false);
    expect(held.refusal).toMatch(/input line still holds text/);
    expect(writeSession).not.toHaveBeenCalled();

    useComposerStore.getState().setCcInputHeld("alpha", false);
    const clear = await send("And keep the rollback line in the commit message");
    expect(clear.taken).toBe(true);
    expect(writeSession).toHaveBeenCalledTimes(1);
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
  // FAILS BEFORE: only a closed question menu cleared a refusal, so the held-input one stood under
  // an empty box after the input line had emptied (owner report 2026-10-14 14:56).
  const live = { menuOpen: false, held: true, text: "my words" };
  it("the held-input refusal goes when the input line empties", () => {
    expect(refusalOutlived(HELD_REFUSAL, live)).toBe(false);
    expect(refusalOutlived(HELD_REFUSAL, { ...live, held: false })).toBe(true);
  });
  it("the menu refusal still follows the menu", () => {
    expect(refusalOutlived(MENU_REFUSAL, { ...live, menuOpen: true })).toBe(false);
    expect(refusalOutlived(MENU_REFUSAL, { ...live, menuOpen: false })).toBe(true);
  });
  it("any refusal goes when the box is empty (there is no text left to keep)", () => {
    expect(refusalOutlived(HELD_REFUSAL, { ...live, text: "  " })).toBe(true);
    expect(refusalOutlived(null, live)).toBe(false);
  });
});

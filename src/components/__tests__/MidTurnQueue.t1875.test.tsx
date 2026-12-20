// @vitest-environment jsdom
//
// T1875 (owner s851 09:50 + ruling 09:58-10:01) - a message sent while a turn runs is Claude Code's
// to queue. The launcher drew it in the conversation as "sent mid-turn · unknown - written, not
// confirmed". Now: it waits in the tray above the composer until Claude Code's transcript says it
// went in, then appears where it entered ("inserted during the turn"), or as the next turn.
//
// The record shapes are the measured ones (CC 2.1.281, the owner's session 4dcadefe):
//   {"type":"queue-operation","operation":"enqueue","content":"..."}  - CC has it queued
//   {"type":"queue-operation","operation":"remove","content":"..."}   - it went into the turn
//   {"type":"queue-operation","operation":"dequeue"}                  - it became the next turn

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup, act, within } from "@testing-library/react";

const h = vi.hoisted(() => ({
  listeners: new Map<string, (e: { payload: unknown }) => void>(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((name: string, cb: (e: { payload: unknown }) => void) => {
    h.listeners.set(name, cb);
    return Promise.resolve(() => h.listeners.delete(name));
  }),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn((cmd: string) => {
    if (cmd === "read_claude_md_size") return Promise.resolve(0);
    if (cmd === "list_slash_commands") return Promise.resolve([]);
    return Promise.resolve(null);
  }),
}));

vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readResumeTranscript: vi.fn(async () => []),
  backfillObservabilityFromTranscript: vi.fn(async () => undefined),
  ptySendKeys: vi.fn(async () => undefined),
}));

vi.mock("react-virtuoso", () => ({
  Virtuoso: ({ data, itemContent, context }: {
    data?: unknown[];
    itemContent?: (i: number, d: unknown, ctx: unknown) => unknown;
    context?: unknown;
  }) => (
    <div data-testid="virtuoso-stub">
      {(data ?? []).map((d, i) => (
        <div key={i}>{itemContent?.(i, d, context) as React.ReactNode}</div>
      ))}
    </div>
  ),
}));

import { StreamView } from "../stream-view/StreamView";
import type { Tab } from "@/stores/tabsStore";
import { useMessageDeliveryStore, __resetDeliveryStoreForTests } from "@/stores/messageDeliveryStore";
import { __resetQueueLedgerForTests } from "@/lib/mid-turn-queue";
import { findCombinedUserEcho } from "@/lib/message-reducers";
import type { RenderedMessage } from "@/lib/claude-session";
import { flushingStreamListener } from "@/__tests__/helpers/stream-records";

const SESSION_ID = "sess-t1875";
const TAB: Tab = {
  tabId: "tab-t1875",
  agentId: "agent",
  label: "agent",
  status: "ready",
  overrides: {},
  session: { session_id: SESSION_ID, working_dir: "/tmp", agent_id: "agent" } as Tab["session"],
};
const MID = "Also keep the timezone argument, the caller needs it";

function push(record: unknown) {
  const cb = flushingStreamListener(h.listeners.get(`claude-stream:${SESSION_ID}`));
  if (!cb) throw new Error("no claude-stream listener");
  act(() => cb({ payload: { type: "stdout", line: JSON.stringify(record) } }));
}
const assistant = (id: string, text: string) => ({
  type: "assistant",
  message: { id, role: "assistant", content: [{ type: "text", text }] },
});

async function mount() {
  render(<StreamView tab={TAB} />);
  await act(async () => {
    await Promise.resolve();
  });
}
function sendMidTurn() {
  act(() => {
    window.dispatchEvent(
      new CustomEvent("lc-local-user-msg", {
        detail: { sessionId: SESSION_ID, text: MID, attachmentPaths: [], msgId: "m1", midTurn: true },
      }),
    );
  });
}
const transcriptText = () => screen.getByTestId("transcript").textContent ?? "";

class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver ??= NoopResizeObserver;
if (!("scrollTo" in Element.prototype)) {
  (Element.prototype as unknown as { scrollTo: () => void }).scrollTo = () => {};
}

beforeEach(() => {
  h.listeners.clear();
  __resetDeliveryStoreForTests();
  __resetQueueLedgerForTests();
});
afterEach(() => cleanup());

describe("T1875 - Claude Code's queue, mirrored in the tray", () => {
  it("THE CASE: a mid-turn send waits in the tray, not in the conversation", async () => {
    await mount();
    push(assistant("a1", "Reading the test and the helper it covers."));
    sendMidTurn();
    expect(transcriptText()).not.toContain(MID);
    const item = screen.getByTestId("tray-cc-item");
    expect(item.textContent).toContain(MID);
    expect(item.textContent).toContain("next pause");
    expect(within(item).getByText("next pause").title).toBe("Claude Code queue · goes in at the next pause");
  });

  it("CC's enqueue record is the delivery evidence: the message is never 'unknown'", async () => {
    await mount();
    sendMidTurn();
    push({ type: "queue-operation", operation: "enqueue", content: MID, sessionId: SESSION_ID });
    expect(useMessageDeliveryStore.getState().stateOf("user-local-m1")).toBe("delivered");
    // still one copy, still in the tray (the enqueue is not a second message)
    expect(screen.getAllByTestId("tray-cc-item")).toHaveLength(1);
    expect(transcriptText()).not.toContain(MID);
  });

  it("remove = it went into the running turn: it leaves the tray and lands where it entered, with the note", async () => {
    await mount();
    push(assistant("a1", "Reading the test."));
    sendMidTurn();
    push({ type: "queue-operation", operation: "enqueue", content: MID });
    push(assistant("a2", "Edited days.ts."));
    push({ type: "queue-operation", operation: "remove", content: MID, reason: "absorbed_mid_turn" });
    push(assistant("a3", "Fixed, and the timezone argument is kept."));
    expect(screen.queryByTestId("tray-cc-item")).toBeNull();
    const text = transcriptText();
    expect(text.indexOf("Edited days.ts.")).toBeLessThan(text.indexOf(MID));
    expect(text.indexOf(MID)).toBeLessThan(text.indexOf("Fixed, and the timezone"));
    const note = screen.getByTestId("inserted-mid-turn-note");
    expect(note.textContent).toContain("inserted during the turn");
  });

  it("B833: a message queued before the pane opened lands where it entered, once", async () => {
    await mount();
    push(assistant("a1", "Edited days.ts."));
    push({ type: "queue-operation", operation: "remove", content: MID, reason: "absorbed_mid_turn" });
    push({ type: "queue-operation", operation: "remove", content: MID, reason: "absorbed_mid_turn" });
    push({ type: "queue-operation", operation: "remove", content: "<task-notification><task-id>x1</task-id></task-notification>", reason: "absorbed_mid_turn" });
    push(assistant("a2", "Kept."));
    const text = transcriptText();
    expect(text.split(MID)).toHaveLength(2);
    expect(text.indexOf("Edited days.ts.")).toBeLessThan(text.indexOf(MID));
    expect(text.indexOf(MID)).toBeLessThan(text.indexOf("Kept."));
    expect(screen.getAllByTestId("inserted-mid-turn-note")).toHaveLength(1);
  });

  it("dequeue = it became the next turn: in the conversation, no 'inserted' note", async () => {
    await mount();
    sendMidTurn();
    push({ type: "queue-operation", operation: "enqueue", content: MID });
    push(assistant("a1", "Done."));
    push({ type: "queue-operation", operation: "dequeue" });
    expect(screen.queryByTestId("tray-cc-item")).toBeNull();
    expect(transcriptText()).toContain(MID);
    expect(screen.queryByTestId("inserted-mid-turn-note")).toBeNull();
  });

  // B573 (d), C42 (CC 2.1.329, measured transcript order): Claude Code writes the `dequeue` BEFORE the
  // finishing turn's last assistant record, then his row. The pane put the queued prompt above that
  // reply ("Warm-up 2 / Warm-up 3 / ok2 / ok3"); Claude Code shows "Warm-up 2 / ok2 / Warm-up 3 / ok3".
  it("a dequeue written before the turn's last reply: the reply stays under its own prompt", async () => {
    const human = (text: string) => ({ type: "user", origin: { kind: "human" }, message: { role: "user", content: text } });
    await mount();
    push(human("Warm-up 2"));
    sendMidTurn();
    push({ type: "queue-operation", operation: "enqueue", content: MID });
    push({ type: "queue-operation", operation: "dequeue" });
    push(assistant("a2", "Reply two"));
    expect(screen.queryByTestId("tray-cc-item")).toBeNull();
    expect(transcriptText().indexOf("Reply two")).toBeLessThan(transcriptText().indexOf(MID));
    push(human(MID));
    push(assistant("a3", "Reply three"));
    const text = transcriptText();
    expect(text.indexOf("Warm-up 2")).toBeLessThan(text.indexOf("Reply two"));
    expect(text.indexOf("Reply two")).toBeLessThan(text.indexOf(MID));
    expect(text.indexOf(MID)).toBeLessThan(text.indexOf("Reply three"));
    expect(text.split(MID)).toHaveLength(2);
  });

  // B573 (d) review: a dequeued bubble whose row carries OTHER words (a slash command's tags,
  // `<bash-input>`, or two queued prompts taken as one turn) was never released and stayed drawn
  // under its own replies. The first user row that begins a turn releases every one.
  it("a queued slash command, claimed by its command row: it lands above that turn's reply", async () => {
    const human = (content: string) => ({ type: "user", origin: { kind: "human" }, message: { role: "user", content } });
    const SLASH = "/review now";
    await mount();
    push(human("Warm-up 2"));
    act(() => {
      window.dispatchEvent(
        new CustomEvent("lc-local-user-msg", {
          detail: { sessionId: SESSION_ID, text: SLASH, attachmentPaths: [], msgId: "m2", midTurn: true },
        }),
      );
    });
    push({ type: "queue-operation", operation: "enqueue", content: SLASH });
    push({ type: "queue-operation", operation: "dequeue" });
    push(assistant("a2", "Reply two"));
    push(human("<command-name>/review</command-name>\n<command-message>review</command-message>\n<command-args>now</command-args>"));
    push(assistant("a3", "Reply three"));
    const text = transcriptText();
    expect(text.indexOf("Reply two")).toBeLessThan(text.indexOf(SLASH));
    expect(text.indexOf(SLASH)).toBeLessThan(text.indexOf("Reply three"));
  });

  // B583: two prompts typed while Claude worked that Claude Code takes as ONE turn - two dequeues,
  // then one user row carrying both texts. They showed twice: their own bubbles and the combined row.
  const FIRST = "Rename the helper to parseDays";
  const SECOND = "And update its callers too";
  const human = (content: unknown) => ({ type: "user", origin: { kind: "human" }, message: { role: "user", content } });
  function twoQueuedTakenAsOneTurn(row: unknown) {
    push(human("Warm-up 2"));
    [FIRST, SECOND].forEach((text, i) =>
      act(() => {
        window.dispatchEvent(
          new CustomEvent("lc-local-user-msg", {
            detail: { sessionId: SESSION_ID, text, attachmentPaths: [], msgId: `m${i + 3}`, midTurn: true },
          }),
        );
      }),
    );
    push({ type: "queue-operation", operation: "enqueue", content: FIRST });
    push({ type: "queue-operation", operation: "enqueue", content: SECOND });
    push({ type: "queue-operation", operation: "dequeue" });
    push({ type: "queue-operation", operation: "dequeue" });
    push(assistant("a2", "Reply two"));
    push(human(row));
    push(assistant("a3", "Reply three"));
  }

  it("B583: two dequeued prompts taken as one turn are drawn once, as his two bubbles", async () => {
    await mount();
    twoQueuedTakenAsOneTurn(`${FIRST}\n${SECOND}`);
    const text = transcriptText();
    expect(text.split(FIRST)).toHaveLength(2);
    expect(text.split(SECOND)).toHaveLength(2);
    expect(text.indexOf("Reply two")).toBeLessThan(text.indexOf(FIRST));
    expect(text.indexOf(FIRST)).toBeLessThan(text.indexOf(SECOND));
    expect(text.indexOf(SECOND)).toBeLessThan(text.indexOf("Reply three"));
  });

  it("B583 review (4): a picture the combined row carries is kept on his bubble", async () => {
    await mount();
    twoQueuedTakenAsOneTurn([
      { type: "text", text: `${FIRST}\n${SECOND}` },
      { type: "image", source: { type: "base64", media_type: "image/png", data: "BBBB" } },
    ]);
    expect(transcriptText().split(FIRST)).toHaveLength(2);
    expect(screen.getAllByTestId("image-thumb")).toHaveLength(1);
  });

  it("B583 review (5): words are never glued across two bubbles", () => {
    const bubble = (id: string, text: string): RenderedMessage => ({
      id,
      role: "user",
      contentBlocks: [{ type: "text", text }],
      timestamp: 1,
      finalized: true,
    });
    const prev = [bubble("user-local-a", "Check the no"), bubble("user-local-b", "thing flag")];
    expect(findCombinedUserEcho(prev, "Check the nothing flag")).toEqual([]);
    expect(findCombinedUserEcho(prev, "Check the no\n\nthing flag")).toEqual([0, 1]);
  });

  it("a notification queued AHEAD of his message is what the first dequeue takes", async () => {
    await mount();
    push({ type: "queue-operation", operation: "enqueue", content: "<task-notification>done</task-notification>" });
    sendMidTurn();
    push({ type: "queue-operation", operation: "enqueue", content: MID });
    push({ type: "queue-operation", operation: "dequeue" });
    expect(screen.getByTestId("tray-cc-item").textContent).toContain(MID);
    push({ type: "queue-operation", operation: "dequeue" });
    expect(screen.queryByTestId("tray-cc-item")).toBeNull();
  });

  it("a remove WITH a reason is a withdrawal: out of the tray, the maintainer's words back in the box", async () => {
    const restored: string[] = [];
    const on = (e: Event) => restored.push((e as CustomEvent<{ content: string }>).detail.content);
    window.addEventListener("lc-insert-prompt", on);
    await mount();
    sendMidTurn();
    push({ type: "queue-operation", operation: "enqueue", content: MID });
    push({ type: "queue-operation", operation: "remove", content: MID, reason: "cleared" });
    push({ type: "queue-operation", operation: "remove", content: "<task-notification>x</task-notification>", reason: "cleared" });
    window.removeEventListener("lc-insert-prompt", on);
    expect(screen.queryByTestId("tray-cc-item")).toBeNull();
    expect(transcriptText()).not.toContain(MID);
    expect(restored).toEqual([MID]);
  });

  it("Send now and Edit wait for Claude Code to draw its queue", async () => {
    await mount();
    sendMidTurn();
    const item = screen.getByTestId("tray-cc-item");
    expect((within(item).getByRole("button", { name: "Send now" }) as HTMLButtonElement).disabled).toBe(true);
    // B251: a message Claude Code never took (no enqueue record yet) can always be taken back to the
    // box - Edit is the way out of a tray that waits for a queue that may never come.
    expect((within(item).getByRole("button", { name: "Edit" }) as HTMLButtonElement).disabled).toBe(false);
  });
});

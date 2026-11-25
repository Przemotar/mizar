// @vitest-environment jsdom
// B585 (7), QA5 C31 (CC 2.1.329): two background agents. Claude Code's screen interleaves - reply,
// "✻ Waiting for 2 background agents to finish", agent 1 finished, its turn's reply, "✻ Worked for
// 3s · done", agent 2 finished, the last reply. The pane drew both reports above the first sub-turn's
// reply (agent 2's report is enqueued while that sub-turn still writes) and neither of the two lines.
// The record shapes are the measured ones (queue-operation enqueue / dequeue, the notification's own
// user row, the result with pending agents); the text is neutral.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { registerScreenReader } from "../pty-screen-registry";
import { handleStreamEvent, subTurnEndLine } from "@/components/stream-view/handle-stream-event";
import type { StreamEventContext, TurnState } from "@/components/stream-view/event-context";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import { conversationMessages, queuedMessages, __resetQueueLedgerForTests } from "../mid-turn-queue";
import type { RenderedMessage } from "../claude-session";
import { turnSignal } from "@/components/stream-view/pane-machine";

const TAB = "tab-b585-7";
const SID = "sid-b585-7";
const box = ["─".repeat(40), "❯ ", "─".repeat(40), "  ⏸ manual mode on"];
const note = (n: number) =>
  `<task-notification><task-id>agent-${n}</task-id><tool-use-id>toolu_${n}</tool-use-id><status>completed</status><summary>Agent "Sleep ${n}" finished</summary></task-notification>`;

function harness() {
  const messages = { current: [] as RenderedMessage[] };
  let turn: TurnState = { inProgress: true, startedAt: Date.now() - 10_000, lastUsage: null };
  const ref = <T,>(current: T) => ({ current });
  const ctx = {
    tab: { tabId: TAB, session: { working_dir: "/mock/alpha" } },
    sessionId: SID,
    setMessages: (f: (prev: RenderedMessage[]) => RenderedMessage[]) => {
      messages.current = f(messages.current);
    },
    setSpinnerPhase: () => {},
    setTurnState: (f: TurnState | ((p: TurnState) => TurnState)) => {
      turn = typeof f === "function" ? f(turn) : f;
    },
    setPtyActivity: () => {},
    dispatchAuq: () => {},
    appendSystemMsg: (text: string) => {
      messages.current = [...messages.current, { id: `s-${messages.current.length}`, role: "system", contentBlocks: [{ type: "system", text }], timestamp: Date.now(), finalized: true }];
    },
    partialBuffer: ref(new Map()),
    pendingSkillBodyRef: ref(null),
    compactCardIdRef: ref(null),
    turnStartedAtRef: ref(Date.now() - 10_000),
    interruptPendingRef: ref(false),
  } as unknown as StreamEventContext;
  return { ctx, messages, turn: () => turn };
}

const ts = () => new Date().toISOString();
const reply = (id: string, text: string) => ({ type: "assistant", timestamp: ts(), message: { id, role: "assistant", content: [{ type: "text", text }] } });
const notifRow = (n: number) => ({ type: "user", origin: { kind: "task-notification" }, timestamp: ts(), message: { role: "user", content: note(n) } });
const shape = (ms: RenderedMessage[]) =>
  conversationMessages(ms).map((m) => {
    const b = m.contentBlocks[0];
    if (m.role === "system" && b?.type === "system") return b.text.replace(/ · done .*$/, " · done");
    const t = b && "text" in b ? (b.text as string) : "";
    return t.includes("<task-notification>") ? `report ${/agent-(\d)/.exec(t)?.[1]}` : t;
  });

describe("B585 review (3) the waiting row's words only for the record's own count", () => {
  it("a row naming another count is not this wait: the record's count is drawn", () => {
    const lines = ["✻ Waiting for 2 background agents to finish", "", "● One finished.", "", ...box];
    expect(subTurnEndLine(lines, 3_000, 1, Date.now()).text).toBe("✻ Waiting for 1 background agent to finish");
    expect(subTurnEndLine(lines, 3_000, 2, Date.now()).text).toBe("✻ Waiting for 2 background agents to finish");
  });
});

describe("B585 (7) background agents in Claude Code's order", () => {
  let lines: string[] = [];
  let unregister: (() => void) | null = null;
  beforeEach(() => {
    __resetQueueLedgerForTests();
    usePaneActivityStore.getState().clear(TAB);
    turnSignal(TAB, { kind: "userInput", now: Date.now() });
    unregister = registerScreenReader(SID, () => ({ lines, dimRows: lines.map(() => false) }));
  });
  afterEach(() => {
    unregister?.();
    unregister = null;
  });

  it("review (2): a report no dequeue placed goes in at the real turn end, or when Claude Code drops it", () => {
    const h = harness();
    const run = (e: unknown) => handleStreamEvent(h.ctx, e as never);
    run({ type: "queue-operation", operation: "enqueue", content: note(1), timestamp: ts() });
    run(reply("m1", "Done."));
    lines = ["❯ go", "", "● Done.", "", ...box];
    run({ type: "result", duration_ms: 2_000 });
    expect(shape(h.messages.current)).toEqual(["Done.", "✻ Baked for 2s · done", "report 1"].map((s) => (s.startsWith("✻") ? expect.stringMatching(/^✻ \S+ for 2s · done$/) : s)));
    // dropped by Claude Code (a remove that is not absorbed_mid_turn): still in the conversation
    run({ type: "queue-operation", operation: "enqueue", content: note(2), timestamp: ts() });
    run({ type: "queue-operation", operation: "remove", content: note(2), reason: "cleared", timestamp: ts() });
    expect(shape(h.messages.current).at(-1)).toBe("report 2");
    expect(queuedMessages(h.messages.current)).toEqual([]);
  });

  it("each report lands after the reply written before it went in; the waiting row and the sub-turn's done line stay", () => {
    const h = harness();
    const run = (e: unknown) => handleStreamEvent(h.ctx, e as never);
    run(reply("m1", "Both launched."));
    // turn 1 ends, two agents pending: Claude Code's spinner row turns into its waiting row
    lines = ["❯ go", "", "● Both launched.", "", "✻ Waiting for 2 background agents to finish", "", ...box];
    run({ type: "result", duration_ms: 2_000, pending_background_agents: 2 });
    // agent 1 reports: enqueued and taken at once, its row begins turn 2
    run({ type: "queue-operation", operation: "enqueue", content: note(1), timestamp: ts() });
    run({ type: "queue-operation", operation: "dequeue", timestamp: ts() });
    run(notifRow(1));
    // agent 2 reports WHILE turn 2 still writes: it waits in Claude Code's queue
    run({ type: "queue-operation", operation: "enqueue", content: note(2), timestamp: ts() });
    expect(queuedMessages(h.messages.current)).toEqual([]); // never in his tray
    run(reply("m2", "One finished."));
    lines = ["❯ go", "", "● One finished.", "", "✻ Worked for 3s · done 11:25", "", ...box];
    run({ type: "result", duration_ms: 3_000, pending_background_agents: 1 });
    run({ type: "queue-operation", operation: "dequeue", timestamp: ts() });
    run(notifRow(2));
    run(reply("m3", "Both finished."));
    expect(shape(h.messages.current)).toEqual([
      "Both launched.",
      "✻ Waiting for 2 background agents to finish",
      "report 1",
      "One finished.",
      "✻ Worked for 3s · done",
      "report 2",
      "Both finished.",
    ]);
  });
});

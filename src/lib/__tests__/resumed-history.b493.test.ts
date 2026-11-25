// B493 - a resumed history against Claude Code 2.1.319's own screen of the same session. Neutral
// fixtures with the SHAPE of the records Claude Code writes (mock names alpha/beta/gamma).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TranscriptMessage, TranscriptBlock } from "@/lib/tauri";
import { transcriptToRenderedMessages } from "@/lib/message-reducers";
import { answersFromResultText } from "@/lib/auq-history";
import { formatStamp, historyTurnFooterText } from "@/lib/turn-duration";
import { parseTaskNotification, decodeXmlEscapes } from "@/lib/task-notification";
import { RECAP_TITLE } from "@/lib/recap";
import { answeredQuestions } from "@/components/claude/tools/AskUserQuestionToolUI";
import { captureRequest, captureToastText } from "@/components/stream-view/use-pane-diagnostics";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import { seenAt, forgetPaneSignals } from "@/stores/paneSignalStore";
import { attentionState } from "@/lib/attention-state";
import { turnSignal } from "@/components/stream-view/pane-machine";

function blk(p: Partial<TranscriptBlock> & { kind: string }): TranscriptBlock {
  return { text: null, tool_use_id: null, tool_name: null, tool_input: null, tool_result_content: null, is_error: null, ...p };
}
function msg(role: string, timestamp: string, blocks: TranscriptBlock[], extra: Partial<TranscriptMessage> = {}): TranscriptMessage {
  return { role, timestamp, blocks, ...extra };
}

const Q1 = "Which build should alpha run?";
const Q2 = 'Ship "beta" now?';
const auqInput = {
  questions: [
    { question: Q1, header: "Build", options: [{ label: "gamma" }, { label: "delta" }] },
    { question: Q2, header: "Ship", options: [{ label: "Yes" }, { label: "No" }] },
  ],
};
const resultText = `User has answered your questions: "${Q1}"="gamma", "${Q2}"="Yes, after the tests". You can now continue with the user's answers in mind.`;

function auqHistory(extra: Partial<TranscriptMessage>): TranscriptMessage[] {
  return [
    msg("user", "2026-01-05T10:00:00.000Z", [blk({ kind: "text", text: "plan it" })]),
    msg("assistant", "2026-01-05T10:00:05.000Z", [blk({ kind: "tool_use", tool_use_id: "toolu_q", tool_name: "AskUserQuestion", tool_input: auqInput })]),
    msg("user", "2026-01-05T10:01:00.000Z", [blk({ kind: "tool_result", tool_use_id: "toolu_q", tool_result_content: resultText })], extra),
  ];
}
function auqResult(history: TranscriptMessage[]) {
  const out = transcriptToRenderedMessages(history);
  for (const m of out) for (const b of m.contentBlocks) if (b.type === "tool_use" && b.toolName === "AskUserQuestion") return b;
  throw new Error("no question card");
}

describe("B493 (13) answered questions in a resumed history", () => {
  it("reads the answers from the record's toolUseResult map", () => {
    const card = auqResult(auqHistory({ tool_answers: { [Q1]: "delta" } }));
    const rows = answeredQuestions(card.input, card.result?.meta);
    expect(rows.map((r) => r.answer)).toEqual(["delta", null]);
  });
  it("reads them from the result text when the record has no map", () => {
    const card = auqResult(auqHistory({}));
    const rows = answeredQuestions(card.input, card.result?.meta);
    expect(rows.map((r) => r.answer)).toEqual(["gamma", "Yes, after the tests"]);
  });
  it("carries his notes (annotations) with the answers", () => {
    const card = auqResult(auqHistory({ tool_answers: { [Q1]: "delta" }, tool_annotations: { [Q1]: "after beta lands" } }));
    expect(card.result?.meta).toEqual({ answers: { [Q1]: "delta" }, annotations: { [Q1]: "after beta lands" } });
    expect(answeredQuestions(card.input, card.result?.meta)[0]!.annotation).toBe("after beta lands");
  });
  it("a note after an answer does not run into it or the next answer", () => {
    const t = `User has answered your questions: "${Q1}"="gamma" user notes: only after alpha, "${Q2}"="No" selected preview: x. You can now continue with the user's answers in mind.`;
    expect(answersFromResultText(t, [Q1, Q2])).toEqual({ [Q1]: "gamma", [Q2]: "No" });
  });
  it("a cut it cannot trust leaves the question unanswered rather than mis-assigned", () => {
    const t = `User has answered your questions: "${Q1}"="gamma" and also "x"="y"`;
    expect(answersFromResultText(t, [Q1])).toEqual({});
  });
  it("'no answer' only when there is none", () => {
    expect(answersFromResultText("User declined to answer questions", [Q1])).toEqual({});
    expect(answersFromResultText(`User has answered your questions: "${Q1}"="gamma". You can now continue.`, [Q1, Q2])).toEqual({ [Q1]: "gamma" });
  });
});

describe("B493 (15) the end-of-turn line in a resumed history", () => {
  const history: TranscriptMessage[] = [
    msg("user", "2026-01-05T10:00:00.000Z", [blk({ kind: "text", text: "go" })]),
    msg("assistant", "2026-01-05T10:03:00.000Z", [blk({ kind: "text", text: "done, alpha" })], {
      turn_duration_ms: 182_000,
      turn_ended_at: "2026-01-05T10:03:02.000Z",
    }),
    msg("system", "2026-01-05T10:04:00.000Z", [blk({ kind: "text", text: "alpha shipped beta" })], { subtype: "away_summary" }),
    msg("user", "2026-01-05T10:05:00.000Z", [blk({ kind: "text", text: "next" })]),
  ];
  it("draws the done line after the turn, with Claude Code's duration and the record's time", () => {
    const out = transcriptToRenderedMessages(history);
    const roles = out.map((m) => m.role);
    expect(roles).toEqual(["user", "assistant", "system", "system", "user"]);
    const footer = out[2]!.contentBlocks[0] as { type: string; text: string };
    expect(footer.type).toBe("system");
    expect(footer.text).toMatch(/^✻ \p{L}+ for 3m 2s · done /u);
    expect(footer.text).toBe(historyTurnFooterText(182_000, Date.parse("2026-01-05T10:03:02.000Z")));
    expect(out[2]!.timestamp).toBe(Date.parse("2026-01-05T10:03:02.000Z"));
  });
  it("the recap after it stays its own row, labelled (B493 19)", () => {
    const out = transcriptToRenderedMessages(history);
    const recap = out[3]!.contentBlocks[0] as { type: string; text: string; title?: string };
    expect(recap).toEqual({ type: "system", text: "alpha shipped beta", title: RECAP_TITLE });
  });
  it("a turn closed by a tool-result-only record still gets its line", () => {
    const h: TranscriptMessage[] = [
      msg("assistant", "2026-01-05T10:00:05.000Z", [blk({ kind: "tool_use", tool_use_id: "t1", tool_name: "Bash", tool_input: {} })]),
      msg("user", "2026-01-05T10:00:09.000Z", [blk({ kind: "tool_result", tool_use_id: "t1", tool_result_content: "ok" })], {
        turn_duration_ms: 9000,
        turn_ended_at: "2026-01-05T10:00:09.500Z",
      }),
    ];
    const out = transcriptToRenderedMessages(h);
    expect(out.map((m) => m.role)).toEqual(["assistant", "system"]);
  });
  it("a record without its own time ends at the message it closes", () => {
    const h: TranscriptMessage[] = [
      msg("assistant", "2026-01-05T10:00:05.000Z", [blk({ kind: "text", text: "done" })], { turn_duration_ms: 5000 }),
    ];
    const out = transcriptToRenderedMessages(h);
    expect(out.map((m) => m.role)).toEqual(["assistant", "system"]);
    expect(out[1]!.timestamp).toBe(Date.parse("2026-01-05T10:00:05.000Z"));
  });
  it("B585 review (4): a sub-turn that ended with agents pending replays Claude Code's waiting row", () => {
    const h: TranscriptMessage[] = [
      msg("assistant", "2026-01-05T10:00:05.000Z", [blk({ kind: "text", text: "both launched" })], { turn_waiting_agents: 2 }),
      msg("assistant", "2026-01-05T10:00:30.000Z", [blk({ kind: "text", text: "both done" })], { turn_duration_ms: 30000 }),
    ];
    const out = transcriptToRenderedMessages(h);
    const text = (i: number) => (out[i]!.contentBlocks[0] as { text: string }).text;
    expect(out.map((m) => m.role)).toEqual(["assistant", "system", "assistant", "system"]);
    expect(text(1)).toBe("✻ Waiting for 2 background agents to finish");
    expect(text(3)).toMatch(/^✻ \S+ for 30s/);
  });
  it("no record, no line", () => {
    const out = transcriptToRenderedMessages(history.filter((m) => m.role !== "system").map((m) => ({ ...m, turn_duration_ms: undefined })));
    expect(out.some((m) => m.role === "system")).toBe(false);
  });
});

describe("B493 (17) thinking times in a resumed history", () => {
  function thinkingMs(h: TranscriptMessage[]) {
    for (const m of transcriptToRenderedMessages(h)) for (const b of m.contentBlocks) if (b.type === "thinking") return b.durationMs;
    throw new Error("no thinking");
  }
  it("is the span Claude Code prints (prompt to the thinking record), not the record's short figure", () => {
    const h = [
      msg("user", "2026-01-05T10:00:00.000Z", [blk({ kind: "text", text: "close?" })]),
      msg("assistant", "2026-01-05T10:00:44.800Z", [blk({ kind: "thinking", text: "alpha is done" })], { thinking_duration_ms: 2243 }),
    ];
    expect(thinkingMs(h)).toBe(44_000); // whole seconds, floored as Claude Code prints them
  });
  it("falls back to the record's own figure when there is no span (first in the window, no times)", () => {
    const first = [msg("assistant", "2026-01-05T10:00:44.800Z", [blk({ kind: "thinking", text: "beta" })], { thinking_duration_ms: 2243 })];
    expect(thinkingMs(first)).toBe(2243);
    const untimed = [
      msg("user", "2026-01-05T10:00:00.000Z", [blk({ kind: "text", text: "go" })]),
      { role: "assistant", timestamp: null, thinking_duration_ms: 2243, blocks: [blk({ kind: "thinking", text: "gamma" })] } as TranscriptMessage,
    ];
    expect(thinkingMs(untimed)).toBe(2243);
    const prevUntimed = [
      { role: "user", timestamp: null, blocks: [blk({ kind: "text", text: "go" })] } as TranscriptMessage,
      msg("assistant", "2026-01-05T10:00:44.800Z", [blk({ kind: "thinking", text: "delta" })], { thinking_duration_ms: 2243 }),
    ];
    expect(thinkingMs(prevUntimed)).toBe(2243);
  });
  it("no field, no time (B69: that Claude Code printed none)", () => {
    const h = [
      msg("user", "2026-01-05T10:00:00.000Z", [blk({ kind: "text", text: "go" })]),
      msg("assistant", "2026-01-05T10:00:44.800Z", [blk({ kind: "thinking", text: "beta" })]),
    ];
    expect(thinkingMs(h)).toBeUndefined();
  });
});

describe("B493 (16) background command notices", () => {
  const n = [
    "<task-notification><task-id>b1</task-id><status>completed</status>",
    '<summary>Background command "cd /mock/alpha &amp;&amp; node build.mjs 2&gt;&amp;1 &lt;in.txt',
    'echo done" completed (exit code 0)</summary></task-notification>',
  ].join("\n");
  it("decodes the envelope's escapes once", () => {
    expect(parseTaskNotification(n)!.summary).toBe('Background command "cd /mock/alpha && node build.mjs 2>&1 <in.txt\necho done" completed (exit code 0)');
    expect(decodeXmlEscapes("&amp;lt; &#38; &#x3c;")).toBe("&lt; & <");
    expect(decodeXmlEscapes(null)).toBeNull();
  });
});

describe("B493 (19) one stamp format", () => {
  it("a clock time today, the day in front of it otherwise", () => {
    const now = new Date(2026, 0, 7, 15, 0).getTime();
    const today = new Date(2026, 0, 7, 14, 4).getTime();
    const older = new Date(2026, 0, 5, 14, 4).getTime();
    const time = new Date(today).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
    expect(formatStamp(today, now)).toBe(time);
    expect(formatStamp(older, now)).not.toBe(time);
    expect(formatStamp(older, now)!.endsWith(`, ${time}`)).toBe(true);
    expect(formatStamp(Number.NaN, now)).toBeNull();
  });
});

describe("B493 (10) the capture toast", () => {
  it("shows only for a capture his own key asked for, in this pane", () => {
    const path = "/mock/captures/pty-alpha-1.txt";
    expect(captureToastText({ path, sessionId: "s1", fromKey: true }, "s1")).toBe("Buffer saved: pty-alpha-1.txt");
    expect(captureToastText({ path, sessionId: "s1" }, "s1")).toBeNull();
    expect(captureToastText({ path, sessionId: "s2", fromKey: true }, "s1")).toBeNull();
  });
  it("a key a person pressed asks with the toast; a synthetic key (the QA harness, the UI driver) without", () => {
    expect(captureRequest({ isTrusted: true }, "s1")).toEqual({ sessionId: "s1", fromKey: true });
    expect(captureRequest({ isTrusted: false }, "s1")).toEqual({ sessionId: "s1", fromKey: false });
  });
});

describe("B493 (18) a resumed closed history starts idle", () => {
  const TAB = "tab-b493";
  beforeEach(() => {
    usePaneActivityStore.getState().clear(TAB);
    forgetPaneSignals(TAB);
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-07T10:00:00.000Z"));
  });
  afterEach(() => vi.useRealTimers());
  it("is idle, not 'your turn', and a later turn end still lights up", () => {
    turnSignal(TAB, { kind: "resumed", lastTurnClosed: true, now: Date.now() });
    const read = () =>
      attentionState({ status: "ready", activity: usePaneActivityStore.getState().byTab[TAB], menuOpen: false, seenAt: seenAt(TAB), now: Date.now() });
    vi.advanceTimersByTime(12_000);
    expect(read().label).toBe("idle");
    vi.advanceTimersByTime(60_000);
    turnSignal(TAB, { kind: "userInput", now: Date.now() });
    turnSignal(TAB, { kind: "transcriptRecord", record: "localCommand", now: Date.now() });
    vi.advanceTimersByTime(1000);
    expect(read().label).toMatch(/^your turn/);
  });
  it("after his send the restore changes nothing and marks nothing seen: a reply ending first still lights up", () => {
    turnSignal(TAB, { kind: "userInput", now: Date.now() });
    vi.advanceTimersByTime(3000);
    turnSignal(TAB, { kind: "transcriptRecord", record: "localCommand", now: Date.now() });
    vi.advanceTimersByTime(1000);
    turnSignal(TAB, { kind: "resumed", lastTurnClosed: true, now: Date.now() });
    expect(seenAt(TAB)).toBe(0);
    const s = attentionState({ status: "ready", activity: usePaneActivityStore.getState().byTab[TAB], menuOpen: false, seenAt: seenAt(TAB), now: Date.now() });
    expect(s.label).toMatch(/^your turn/);
  });
});

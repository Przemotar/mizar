// @vitest-environment jsdom
// B410 stage 1: the SessionMachine reproduces today's turn decisions (StreamView's refs,
// use-stream-listeners, screen-turn-done, stale-status, paneActivityStore). One test per
// transition, then replays shaped like the gate states 64-b317, 84-b394, 75-b391 and 72-b389.
import { describe, it, expect } from "vitest";
import {
  initialSessionState,
  reduce,
  SCREEN_END_HOLD_MS,
  turnMarks,
  type Effect,
  type SessionState,
  type Signal,
} from "@/lib/session-machine";
import type { PtyStatus } from "@/lib/pty-activity";

const st = (s: number, extra: Partial<PtyStatus> = {}): PtyStatus => ({
  verb: "Catapulting",
  detail: `${s}s · ↓ 88 tokens · esc to interrupt`,
  activity: null,
  activityDetail: null,
  tip: null,
  ...extra,
});
/** A send as send-message makes it: markUserInput, markActivity, then the local echo. */
const send = (now: number): Signal[] => [
  { kind: "userInput", now },
  { kind: "heartbeat", now },
  { kind: "localSend", now },
];
const DONE = "✻ Baked for 3s · done 3:34 PM";

function run(signals: Signal[], from: SessionState = initialSessionState()) {
  let state = from;
  const effects: Effect[] = [];
  for (const sig of signals) {
    const step = reduce(state, sig);
    state = step.state;
    effects.push(...step.effects);
  }
  return { state, effects };
}
const kinds = (effects: Effect[]) =>
  effects
    .filter((e) => e.kind !== "status")
    .map((e) => (e.kind === "turnStarted" ? `start:${e.how}` : e.kind === "turnEnded" ? `end:${e.how}` : e.kind === "announceEnd" ? (e.quiet ? "quiet" : "announce") : e.kind));

describe("B410 - one transition at a time", () => {
  it("a send starts the turn at its own moment", () => {
    const { state, effects } = run([...send(1000)]);
    expect(state).toMatchObject({ inProgress: true, startedAt: 1000, parserArmed: false });
    expect(effects).toEqual([{ kind: "turnStarted", at: 1000, how: "send" }]);
  });

  it("its result ends it and announces the end", () => {
    const { state, effects } = run([
      ...send(1000),
      { kind: "transcriptRecord", record: "result", now: 5000 },
    ]);
    expect(state).toMatchObject({ inProgress: false, startedAt: null, lastEndAt: 5000 });
    expect(kinds(effects)).toEqual(["start:send", "end:result", "announce"]);
  });

  it("an assistant record opens a turn nobody announced; the result closes it", () => {
    const { state, effects } = run([{ kind: "transcriptRecord", record: "assistant", now: 2000 }]);
    expect(state).toMatchObject({ inProgress: true, startedAt: 2000 });
    expect(kinds(effects)).toEqual(["start:record"]);
  });

  it("a spinner on screen arms a turn, started at now - its clock; its leaving closes it", () => {
    const a = run([{ kind: "screenStatus", status: st(4), now: 10_000 }]);
    expect(a.state).toMatchObject({ inProgress: true, startedAt: 6000, parserArmed: true, spinnerTurn: 6000 });
    const b = run([{ kind: "screenStatus", status: null, now: 11_000 }], a.state);
    expect(b.state).toMatchObject({ inProgress: false, parserArmed: false, parserClosedTurn: 6000 });
    expect(kinds(b.effects)).toEqual(["end:spinnerGone"]);
  });

  it("a full-screen view opening does not arm a turn (B250 B7)", () => {
    const { state } = run([{ kind: "screenStatus", status: st(1), now: 1000, armsTurn: false }]);
    expect(state.inProgress).toBe(false);
  });

  it("a spinner does not close a turn the transport opened", () => {
    const { state } = run([
      ...send(1000),
      { kind: "screenStatus", status: st(1), now: 2000 },
      { kind: "screenStatus", status: null, now: 3000 },
    ]);
    expect(state).toMatchObject({ inProgress: true, startedAt: 1000, spinnerTurn: 1000 });
  });

  it("B317: a screen-armed turn is closed by its done row, and its result is owed", () => {
    const { state, effects } = run([
      ...send(1000),
      { kind: "screenStatus", status: st(1), now: 2000 },
      { kind: "screenDoneRow", doneRow: DONE, now: 4000 },
    ]);
    expect(state).toMatchObject({ inProgress: false, screenEndAt: 4000, resultsOwedAt: [4000], lastEndAt: 4000 });
    expect(kinds(effects)).toEqual(["start:send", "end:screen", "screenEnd"]);
    // the late reply does not re-open the turn; the late result only writes its done line
    const late = run(
      [
        { kind: "transcriptRecord", record: "assistant", now: 4300 },
        { kind: "transcriptRecord", record: "result", now: 6500 },
      ],
      state,
    );
    expect(late.state).toMatchObject({ inProgress: false, screenEndAt: 0, resultsOwedAt: [] });
    expect(kinds(late.effects)).toEqual(["owedResult"]);
  });

  it("E27: the machine holds every turn field the store shows (one model)", () => {
    const ended = run([...send(1000), { kind: "screenStatus", status: st(1), now: 2000 }, { kind: "screenDoneRow", doneRow: DONE, now: 4000 }]);
    expect(turnMarks(ended.state)).toMatchObject({ lastEndTurnTs: 4000, screenEndAt: 4000, resultsOwedAt: [4000], endSeq: 0 });
    // the owed result: taken down, the end sequence moves (B158), the end does not
    const owed = run([{ kind: "transcriptRecord", record: "result", now: 5000 }], ended.state);
    expect(turnMarks(owed.state)).toMatchObject({ lastEndTurnTs: 4000, screenEndAt: 0, resultsOwedAt: [], endSeq: 1 });
    // B491: a sub-turn ended in the millisecond of the last end - the wait is activity after it
    const waited = run([...send(1000), { kind: "transcriptRecord", record: "result", now: 3000 }, { kind: "waitingAgents", n: 2, now: 3000 }]);
    expect(turnMarks(waited.state)).toMatchObject({ lastActivityTs: 3001, lastEndTurnTs: 3000, waitingAgents: 2 });
    // B491: a task notification's record opens the clock of a turn nobody typed, once
    const opened = run([{ kind: "turnOpened", at: 2500, now: 3500 }, { kind: "turnOpened", at: 3400, now: 3600 }], waited.state);
    expect(turnMarks(opened.state).turnOpenedTs).toBe(3001);
    // B337: a resume needs two heartbeats a second apart after the settle to confirm a turn
    const resumed = run([{ kind: "resumed", lastTurnClosed: false, now: 10_000 }, { kind: "heartbeat", now: 14_100 }]);
    expect(turnMarks(resumed.state)).toMatchObject({ resumeUnconfirmed: true, resumeBeatTs: 14_100 });
    expect(turnMarks(run([{ kind: "heartbeat", now: 15_200 }], resumed.state).state).resumeUnconfirmed).toBe(false);
  });

  it("B317: no done row ends a turn whose spinner was never seen, nor the row there when it came", () => {
    expect(run([...send(1000), { kind: "screenDoneRow", doneRow: DONE, now: 2000 }]).state.inProgress).toBe(true);
    const sameRow = run([
      { kind: "screenDoneRow", doneRow: DONE, now: 500 },
      ...send(1000),
      { kind: "screenStatus", status: st(1), now: 2000 },
      { kind: "screenDoneRow", doneRow: DONE, now: 3000 },
    ]);
    expect(sameRow.state.inProgress).toBe(true);
  });

  it("B317: the spinner-closed turn's done row still ends it on the header (owed result)", () => {
    const { state, effects } = run([
      { kind: "screenStatus", status: st(2), now: 10_000 },
      { kind: "screenLive", now: 10_000 },
      { kind: "screenStatus", status: null, now: 11_000 },
      { kind: "screenDoneRow", doneRow: DONE, now: 11_100 },
    ]);
    expect(state).toMatchObject({ inProgress: false, parserClosedTurn: null, spinnerTurn: null, resultsOwedAt: [11_100] });
    expect(kinds(effects)).toEqual(["start:screen", "end:spinnerGone", "screenEnd"]);
  });

  it("B317 hold: a send releases it, so the next assistant record opens a turn again", () => {
    const ended = run([
      ...send(1000),
      { kind: "screenStatus", status: st(1), now: 2000 },
      { kind: "screenDoneRow", doneRow: DONE, now: 3000 },
    ]).state;
    expect(run([{ kind: "transcriptRecord", record: "assistant", now: 3100 }], ended).state.inProgress).toBe(false);
    expect(run([{ kind: "transcriptRecord", record: "assistant", now: 3000 + SCREEN_END_HOLD_MS }], ended).state.inProgress).toBe(true);
    const sent = run([...send(3200), { kind: "transcriptRecord", record: "result", now: 3300 }], ended).state;
    // the owed result is taken by the first result, which then does not end the new turn
    expect(sent.inProgress).toBe(true);
  });

  it("B252: a leftover spinner (started before the last turn end) is no status and arms nothing", () => {
    const { state, effects } = run([
      { kind: "transcriptRecord", record: "result", now: 100_000 },
      { kind: "screenStatus", status: st(469), now: 101_000 },
    ]);
    expect(state.inProgress).toBe(false);
    expect(effects.filter((e) => e.kind === "status")).toEqual([{ kind: "status", status: null }]);
  });

  it("B394: a ticking Stop-hook spinner is live although it started before the turn end", () => {
    const hook = (s: number) => st(s, { detail: `${s}s · ↓ 1.1k tokens · running Stop hook` });
    const { state, effects } = run([
      { kind: "transcriptRecord", record: "result", now: 100_000 },
      { kind: "screenStatus", status: hook(20), now: 101_000 },
      { kind: "screenStatus", status: hook(21), now: 102_000 },
    ]);
    expect(state).toMatchObject({ inProgress: true, startedAt: 81_000, parserArmed: true });
    expect(effects.filter((e) => e.kind === "status").map((e) => (e as { status: unknown }).status !== null)).toEqual([false, true]);
  });

  it("an interrupt the transcript never confirms ends the turn after 2.5 s of quiet (s813)", () => {
    const base = run([...send(1000), { kind: "interrupt", now: 2000 }]).state;
    expect(run([{ kind: "tick", now: 4000 }], base).state.inProgress).toBe(true);
    const done = run([{ kind: "tick", now: 4600 }], base);
    expect(done.state).toMatchObject({ inProgress: false, interruptPending: false, lastEndAt: 4600 });
    expect(kinds(done.effects)).toEqual(["end:interrupt", "announce"]);
    // a stream event after the interrupt pushes the confirmation out
    expect(run([{ kind: "streamActivity", now: 4000 }, { kind: "tick", now: 4600 }], base).state.inProgress).toBe(true);
    // a result confirms it at once
    expect(run([{ kind: "transcriptRecord", record: "result", now: 2500 }], base).state.interruptPending).toBe(false);
  });

  it("a failed send ends the turn, queued or not", () => {
    for (const queued of [false, true]) {
      const { state, effects } = run([...send(1000), { kind: "sendFailed", now: 1100, queued }]);
      expect(state.inProgress).toBe(false);
      expect(kinds(effects)).toEqual(["start:send", "end:sendFailed", "announce"]);
    }
  });

  it("a mid-turn send joins the running turn; with none running it starts one", () => {
    const joined = run([...send(1000), { kind: "localSend", now: 5000, midTurn: true }]);
    expect(joined.state.startedAt).toBe(1000);
    expect(kinds(joined.effects)).toEqual(["start:send"]);
    expect(run([{ kind: "localSend", now: 5000, midTurn: true }]).state).toMatchObject({ inProgress: true, startedAt: 5000 });
  });

  it("a compaction ends quietly (idle / auto) or as his turn (/compact); its done row ends nothing", () => {
    const auto = run([...send(1000), { kind: "transcriptRecord", record: "compactBoundary", trigger: "auto", now: 2000 }]);
    expect(auto.state).toMatchObject({ inProgress: false, compactCard: true, lastEndAt: 0 });
    expect(kinds(auto.effects)).toEqual(["start:send", "end:compaction", "quiet"]);
    const manual = run([...send(1000), { kind: "transcriptRecord", record: "compactBoundary", trigger: "manual", now: 2000 }]);
    expect(kinds(manual.effects)).toEqual(["start:send", "end:compaction", "announce"]);
    // the compaction row as this turn's spinner: its done row does not end the turn (B317 S2)
    const row = run([
      ...send(1000),
      { kind: "screenStatus", status: st(3, { compact: { label: "Compacting conversation" } as unknown as PtyStatus["compact"] }), now: 2000 },
      { kind: "screenDoneRow", doneRow: DONE, now: 3000 },
    ]);
    expect(row.state.inProgress).toBe(true);
    // messages-derived compacting (the caller's hint) blocks it too
    const hinted = run([
      ...send(1000),
      { kind: "screenStatus", status: st(1), now: 2000 },
      { kind: "screenDoneRow", doneRow: DONE, now: 3000, compacting: true },
    ]);
    expect(hinted.state.inProgress).toBe(true);
  });

  it("a local command, a refused prompt, the session's end and a rewind end the turn", () => {
    for (const [sig, how] of [
      [{ kind: "transcriptRecord", record: "localCommand", now: 2000 }, "end:localCommand"],
      [{ kind: "transcriptRecord", record: "promptRefused", now: 2000 }, "end:refused"],
      [{ kind: "sessionEnd", now: 2000 }, "end:sessionEnd"],
      [{ kind: "externalEnd", how: "rewound", now: 2000 }, "end:rewound"],
      [{ kind: "externalEnd", how: "stranded", now: 2000 }, "end:stranded"],
    ] as Array<[Signal, string]>) {
      const { state, effects } = run([...send(1000), sig]);
      expect(state.inProgress).toBe(false);
      expect(kinds(effects)).toContain(how);
    }
    // a stranded send never ends a turn the screen opened
    expect(run([{ kind: "screenStatus", status: st(1), now: 1000 }, { kind: "externalEnd", how: "stranded", now: 2000 }]).state.inProgress).toBe(true);
  });

  it("E27 B491: the agents' wait ending with no final record ends the turn quietly", () => {
    const { state, effects } = run([...send(1000), { kind: "externalEnd", how: "agentsGone", now: 9000 }]);
    expect(state.inProgress).toBe(false);
    expect(effects).toContainEqual({ kind: "announceEnd", quiet: true });
    expect(state.lastEndAt).toBe(0); // nothing announced: the activity goes back to the last end
  });

  it("E27 s813: only Claude Code's own heartbeat or a send into an idle pane resets the interrupt clock", () => {
    const base = run([...send(1000), { kind: "interrupt", now: 2000 }]).state;
    // a send's own heartbeat and a send into the running turn are not Claude Code speaking
    const quiet = run([{ kind: "heartbeat", now: 3000 }, { kind: "localSend", now: 3000, midTurn: true }, { kind: "tick", now: 4600 }], base);
    expect(kinds(quiet.effects)).toEqual(["end:interrupt", "announce"]);
    const heard = run([{ kind: "heartbeat", now: 3000, stream: true }, { kind: "tick", now: 4600 }], base);
    expect(heard.state.inProgress).toBe(true);
  });
});

describe("B410 - replays shaped like the gate states", () => {
  it("64-b317 done-line-ends-spinner: send, spinner 1-3 s, tool records, idle screen, late reply, result", () => {
    const t0 = 50_000;
    const { state, effects } = run([
      { kind: "transcriptRecord", record: "assistant", now: t0 - 5000 },
      { kind: "transcriptRecord", record: "result", now: t0 - 4900 },
      ...send(t0),
      { kind: "screenStatus", status: st(1), now: t0 + 100 },
      { kind: "screenLive", now: t0 + 100 },
      { kind: "screenStatus", status: st(2), now: t0 + 450 },
      { kind: "screenStatus", status: st(3), now: t0 + 800 },
      { kind: "transcriptRecord", record: "assistant", now: t0 + 1150 },
      { kind: "transcriptRecord", record: "user", now: t0 + 1150 },
      { kind: "screenStatus", status: null, now: t0 + 1500 },
      { kind: "screenDoneRow", doneRow: DONE, now: t0 + 1600 },
      { kind: "transcriptRecord", record: "assistant", now: t0 + 1800 },
      { kind: "transcriptRecord", record: "result", now: t0 + 3800 },
    ]);
    expect(kinds(effects)).toEqual(["start:record", "end:result", "announce", "start:send", "end:screen", "screenEnd", "owedResult"]);
    expect(state.inProgress).toBe(false);
  });

  it("64-b317 late-result-keeps-next-turn: A ends on screen, its result lands, B's spinner runs on", () => {
    const t0 = 50_000;
    const a = run([
      ...send(t0),
      { kind: "screenStatus", status: st(3), now: t0 + 800 },
      { kind: "screenDoneRow", doneRow: DONE, now: t0 + 2000 },
      { kind: "transcriptRecord", record: "assistant", now: t0 + 2700 },
      { kind: "transcriptRecord", record: "result", now: t0 + 3000 },
      // the tray drains B
      ...send(t0 + 3100),
      { kind: "screenStatus", status: st(1), now: t0 + 3500 },
      { kind: "screenStatus", status: st(2), now: t0 + 3850 },
    ]);
    expect(a.state).toMatchObject({ inProgress: true, startedAt: t0 + 3100, spinnerTurn: t0 + 3100 });
    expect(kinds(a.effects)).toEqual(["start:send", "end:screen", "screenEnd", "owedResult", "start:send"]);
  });

  it("84-b394 stop-hook-working: a finished transcript, then the hook phase ticking", () => {
    const t0 = 80_000;
    const frames: Signal[] = [0, 1, 2, 3, 4].map((k) => ({
      kind: "screenStatus",
      status: st(20 + k, { detail: `${20 + k}s · ↓ 1.1k tokens · running Stop hook` }),
      now: t0 + 1000 + k * 1000,
    }));
    const { state, effects } = run([
      { kind: "transcriptRecord", record: "assistant", now: t0 },
      { kind: "transcriptRecord", record: "result", now: t0 },
      ...frames,
    ]);
    expect(kinds(effects)).toEqual(["start:record", "end:result", "announce", "start:screen"]);
    expect(state).toMatchObject({ inProgress: true, parserArmed: true, startedAt: t0 + 2000 - 21_000 });
  });

  it("75-b391 esc-confirm: a screen-armed turn, then the interrupt goes out and nothing confirms it", () => {
    const { state, effects } = run([
      { kind: "screenStatus", status: st(1), now: 1000 },
      { kind: "screenStatus", status: st(2), now: 1250 },
      { kind: "screenStatus", status: st(3), now: 1500 },
      { kind: "interrupt", now: 2000 },
      { kind: "tick", now: 3000 },
      { kind: "tick", now: 6000 },
    ]);
    expect(kinds(effects)).toEqual(["start:screen", "end:interrupt", "announce"]);
    expect(state.inProgress).toBe(false);
  });
});

// B854 (QA on Claude Code 2.1.332): a message Claude Code takes from its own queue starts the next
// turn on screen ("* Noodling…", no clock) before the last turn's `result` lands. The result must not
// leave the pane idle under that spinner: the turn re-arms as the screen's, and the spinner's leaving
// ends it.
import { describe, it, expect } from "vitest";
import { initialSessionState, reduce, turnMarks, type Effect, type SessionState, type Signal } from "@/lib/session-machine";
import type { PtyStatus } from "@/lib/pty-activity";
import { derivePaneState } from "@/stores/paneActivityStore";

const noodling: PtyStatus = { verb: "Noodling", detail: "" };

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

const sendThenQueued: Signal[] = [
  { kind: "userInput", now: 1000 },
  { kind: "heartbeat", now: 1000 },
  { kind: "localSend", now: 1000 },
  { kind: "transcriptRecord", record: "assistant", now: 3000 },
  // the next turn's spinner, drawn while turn 1 is still open in the transcript
  { kind: "screenStatus", status: noodling, now: 9000 },
];

describe("B854 - a turn end under a live spinner", () => {
  it("the result re-arms the turn the spinner on screen runs; the spinner leaving ends it", () => {
    const afterResult = run([...sendThenQueued, { kind: "transcriptRecord", record: "result", now: 10_000 }]);
    expect(afterResult.state.inProgress).toBe(true);
    expect(afterResult.state.parserArmed).toBe(true);
    expect(afterResult.state.lastEndAt).toBe(10_000); // turn 1's end is still announced
    expect(kinds(afterResult.effects)).toEqual(["start:send", "end:result", "announce", "start:screen"]);
    // the header reads working, not idle (activity after the last end)
    expect(derivePaneState("ready", turnMarks(afterResult.state), 12_000)).toBe("busy");

    const gone = run([{ kind: "screenStatus", status: null, now: 20_000 }], afterResult.state);
    expect(gone.state.inProgress).toBe(false);
    expect(kinds(gone.effects)).toEqual(["end:spinnerGone"]);
    // its done row then ends it for the header (B317), owing turn 2's result
    const done = run([{ kind: "screenDoneRow", doneRow: "✻ Noodled for 10s · done 16:59", now: 20_100 }], gone.state);
    expect(kinds(done.effects)).toEqual(["screenEnd"]);
    expect(derivePaneState("ready", turnMarks(done.state), 21_000)).toBe("ready");
    const result2 = run([{ kind: "transcriptRecord", record: "result", now: 22_000 }], done.state);
    expect(kinds(result2.effects)).toEqual(["owedResult"]);
    expect(result2.state.inProgress).toBe(false);
  });

  it("a local command's record re-arms it the same way", () => {
    const { state, effects } = run([...sendThenQueued, { kind: "transcriptRecord", record: "localCommand", now: 10_000 }]);
    expect(state.inProgress).toBe(true);
    expect(kinds(effects)).toEqual(["start:send", "end:localCommand", "announce", "start:screen"]);
  });

  it("a result with no status on screen still ends the turn", () => {
    const { state, effects } = run([
      ...sendThenQueued,
      { kind: "screenStatus", status: null, now: 9500 },
      { kind: "transcriptRecord", record: "result", now: 10_000 },
    ]);
    expect(state.inProgress).toBe(false);
    expect(kinds(effects)).toEqual(["start:send", "end:result", "announce"]);
    expect(derivePaneState("ready", turnMarks(state), 11_000)).toBe("ready");
  });

  it("a stale status (its clock started well before the end, not ticking) does not re-arm", () => {
    const { state, effects } = run([
      ...sendThenQueued.slice(0, 4),
      { kind: "screenStatus", status: { verb: "Baking", detail: "8s · esc to interrupt" }, now: 9000 },
      { kind: "transcriptRecord", record: "result", now: 13_000 },
    ]);
    expect(state.inProgress).toBe(false);
    expect(kinds(effects)).toEqual(["start:send", "end:result", "announce"]);
  });

  it("not after a done row was read (the screen reads one only with no status on it)", () => {
    const { state } = run([
      ...sendThenQueued,
      { kind: "screenDoneRow", doneRow: "✻ Baked for 9s · done 16:58", now: 9500 },
      { kind: "transcriptRecord", record: "result", now: 10_000 },
    ]);
    expect(state.inProgress).toBe(false);
  });

  it("not while a question or permission menu is on screen (the status reader stops there)", () => {
    const { state } = run([...sendThenQueued, { kind: "transcriptRecord", record: "result", now: 10_000, menuOpen: true }]);
    expect(state.inProgress).toBe(false);
  });

  it("not a status a full-screen view opening drew (it arms nothing)", () => {
    const { state } = run([
      ...sendThenQueued.slice(0, 4),
      { kind: "screenStatus", status: noodling, now: 9000, armsTurn: false },
      { kind: "transcriptRecord", record: "result", now: 10_000 },
    ]);
    expect(state.inProgress).toBe(false);
  });
});

// B854 (QA on Claude Code 2.1.332): a message Claude Code takes from its own queue starts the next
// turn on screen ("* Noodling…", no clock) before the last turn's `result` lands. The result must not
// leave the pane idle under that spinner: the turn re-arms as the screen's, and the spinner's leaving
// ends it. Bounded: only right after Claude Code's queue was on screen, with a spinner row and no
// menu on the screen read as the record lands, never after the session ended or was restored.
import { describe, it, expect } from "vitest";
import { initialSessionState, reduce, turnMarks, type Effect, type SessionState, type Signal, type TurnEndScreen } from "@/lib/session-machine";
import type { PtyStatus } from "@/lib/pty-activity";
import { derivePaneState } from "@/stores/paneActivityStore";
import { turnEndScreen } from "@/components/stream-view/pane-machine";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** How long a drawn queue still counts (session-machine.ts). */
const CC_QUEUE_REARM_MS = 15_000;

/** A real question screen (Claude Code 2.1.287). */
const questionScreen = () =>
  readFileSync(join(__dirname, "..", "tui-fixtures", "auq-ss-type-something-2.1.287.txt"), "utf8").split("\n---\n")[1]!.split("\n");

const noodling: PtyStatus = { verb: "Noodling", detail: "" };
const SPINNER: TurnEndScreen = { status: true, menu: false };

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

/** His send, the reply, a message he typed into Claude Code's own queue, which Claude Code takes at
 *  the turn end: the queue leaves the screen and the next turn's spinner is drawn while turn 1 is
 *  still open in the transcript. */
const sendThenQueued: Signal[] = [
  { kind: "userInput", now: 1000 },
  { kind: "heartbeat", now: 1000 },
  { kind: "localSend", now: 1000 },
  { kind: "transcriptRecord", record: "assistant", now: 3000 },
  { kind: "ccQueue", queued: true, now: 4000 },
  { kind: "ccQueue", queued: false, now: 8900 },
  { kind: "screenStatus", status: noodling, now: 9000 },
];
const result = (now: number, screen: TurnEndScreen | null = SPINNER): Signal => ({
  kind: "transcriptRecord",
  record: "result",
  now,
  screen,
});

describe("B854 - a turn end under the spinner of the turn Claude Code took from its queue", () => {
  it("the result re-arms the turn the spinner on screen runs; the spinner leaving ends it", () => {
    const afterResult = run([...sendThenQueued, result(10_000)]);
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
    const result2 = run([result(22_000, null)], done.state);
    expect(kinds(result2.effects)).toEqual(["owedResult"]);
    expect(result2.state.inProgress).toBe(false);
  });

  it("a local command's record re-arms it the same way", () => {
    const { state, effects } = run([...sendThenQueued, { kind: "transcriptRecord", record: "localCommand", now: 10_000, screen: SPINNER }]);
    expect(state.inProgress).toBe(true);
    expect(kinds(effects)).toEqual(["start:send", "end:localCommand", "announce", "start:screen"]);
  });

  it("a result with no status on screen still ends the turn", () => {
    const { state, effects } = run([...sendThenQueued, { kind: "screenStatus", status: null, now: 9500 }, result(10_000, { status: false, menu: false })]);
    expect(state.inProgress).toBe(false);
    expect(kinds(effects)).toEqual(["start:send", "end:result", "announce"]);
    expect(derivePaneState("ready", turnMarks(state), 11_000)).toBe("ready");
  });

  it("a stale status (its clock started well before the end, not ticking) does not re-arm", () => {
    const { state, effects } = run([
      ...sendThenQueued.slice(0, 6),
      { kind: "screenStatus", status: { verb: "Baking", detail: "8s · esc to interrupt" }, now: 9000 },
      result(13_000),
    ]);
    expect(state.inProgress).toBe(false);
    expect(kinds(effects)).toEqual(["start:send", "end:result", "announce"]);
  });

  it("not after a done row was read (the screen reads one only with no status on it)", () => {
    const { state } = run([...sendThenQueued, { kind: "screenDoneRow", doneRow: "✻ Baked for 9s · done 16:58", now: 9500 }, result(10_000)]);
    expect(state.inProgress).toBe(false);
  });

  it("not a status a full-screen view opening drew (it arms nothing)", () => {
    const { state } = run([...sendThenQueued.slice(0, 6), { kind: "screenStatus", status: noodling, now: 9000, armsTurn: false }, result(10_000)]);
    expect(state.inProgress).toBe(false);
  });

  // review 1: a shared session's screen is frozen at its last frame and never publishes again
  it("not after the session ended (the kept status is forgotten), nor after a restore", () => {
    const ended = run([...sendThenQueued, { kind: "sessionEnd", now: 9500 }, result(10_000)]);
    expect(ended.state.inProgress).toBe(false);
    expect(ended.state.statusOnScreen).toBeNull();
    const restored = run([
      { kind: "ccQueue", queued: true, now: 500 },
      { kind: "screenStatus", status: noodling, now: 900 },
      { kind: "resumed", now: 1000, lastTurnClosed: true },
      result(6000),
    ]);
    expect(restored.state.inProgress).toBe(false);
    expect(restored.state.statusOnScreen).toBeNull();
  });

  // review 2: decided from the screen read as the record lands, not from the store's menu flag
  it("not when the screen read as the record lands shows a menu or no spinner, or none was read", () => {
    // Claude Code writes turn_duration when a turn pauses on a question too
    expect(run([...sendThenQueued, result(10_000, { status: true, menu: true })]).state.inProgress).toBe(false);
    expect(run([...sendThenQueued, result(10_000, { status: false, menu: true })]).state.inProgress).toBe(false);
    expect(run([...sendThenQueued, result(10_000, { status: false, menu: false })]).state.inProgress).toBe(false);
    expect(run([...sendThenQueued, result(10_000, null)]).state.inProgress).toBe(false);
  });

  it("the screen read: a spinner row, a question menu", () => {
    const box = ["─".repeat(60), "❯ ", "─".repeat(60), "  ? for shortcuts"];
    expect(turnEndScreen(["", "✻ Noodling… (esc to interrupt)", "", ...box])).toEqual({ status: true, menu: false });
    expect(turnEndScreen(["", "✻ Baked for 9s · done 16:58", "", ...box])).toEqual({ status: false, menu: false });
    // 2.1.332 draws it with no clock (the QA frame)
    expect(turnEndScreen(["✻ Baked for 9s · done 16:58", "", "❯ Write the numbers 1 to 5", "", "* Noodling…", "", ...box])?.status).toBe(true);
    expect(turnEndScreen(questionScreen())?.menu).toBe(true);
    expect(turnEndScreen(null)).toBeNull();
  });

  // review 3: a leftover row (B252) has no end but its leaving, so the re-arm is bounded to the case
  it("only right after Claude Code's own queue was on screen", () => {
    const noQueue = sendThenQueued.filter((s) => s.kind !== "ccQueue");
    expect(run([...noQueue, result(10_000)]).state.inProgress).toBe(false);
    const longAgo = run([...sendThenQueued, result(8900 + CC_QUEUE_REARM_MS + 1)]);
    expect(longAgo.state.inProgress).toBe(false);
    // still on screen at the end counts too
    const still = sendThenQueued.filter((s) => !(s.kind === "ccQueue" && !s.queued));
    expect(run([...still, result(10_000 + CC_QUEUE_REARM_MS * 2)]).state.inProgress).toBe(true);
  });
});

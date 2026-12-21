// @vitest-environment jsdom
// B853 (QA run on Claude Code 2.1.332): a send made the pane "working" - a random verb, Mizar's own
// clock and "esc to interrupt" - before Claude Code had taken the message, so the next send went as
// a mid-turn one and Esc reached an idle Claude Code. Until Claude Code shows its first sign, the
// turn a send opened is `sendUnconfirmed` and the store's marks do not derive "busy".
import { describe, it, expect } from "vitest";
import { initialSessionState, reduce, SEND_STOP_KEPT_MS, SEND_STOP_MS, turnMarks, type Effect, type SessionState, type Signal } from "@/lib/session-machine";
import { busyOrSending, derivePaneState, type PaneActivity } from "@/stores/paneActivityStore";
import { attentionState } from "@/lib/attention-state";
import type { PtyStatus } from "@/lib/pty-activity";

const crunching = (s: number): PtyStatus => ({ verb: "Crunching", detail: `${s}s · esc to interrupt`, activity: null, activityDetail: null, tip: null });
/** A send as send-message makes it: his input, the local heartbeat, then the local echo. */
const send = (now: number, midTurn = false): Signal[] => [
  { kind: "userInput", now, midTurn },
  { kind: "heartbeat", now },
  { kind: "localSend", now, midTurn },
];
function run(signals: Signal[], from: SessionState = initialSessionState()): SessionState {
  return signals.reduce((s, sig) => reduce(s, sig).state, from);
}
const pane = (s: SessionState, now: number) => derivePaneState("ready", turnMarks(s) as PaneActivity, now);

describe("B853 - a send Claude Code has not taken yet", () => {
  it("after the send alone the store's marks do not derive busy", () => {
    const s = run(send(1000));
    expect(s.inProgress).toBe(true);
    expect(s.sendUnconfirmed).toBe(true);
    expect(pane(s, 1500)).not.toBe("busy");
    // Claude Code redrawing its input line (PTY heartbeats) is no sign of the turn
    const later = run([{ kind: "heartbeat", now: 2000 }, { kind: "heartbeat", now: 2500, stream: true }], s);
    expect(later.sendUnconfirmed).toBe(true);
    expect(pane(later, 2600)).not.toBe("busy");
  });

  it("Claude Code's spinner on screen makes it busy", () => {
    const s = run([...send(1000), { kind: "screenStatus", status: crunching(1), now: 2200 }]);
    expect(s.sendUnconfirmed).toBe(false);
    expect(pane(s, 2300)).toBe("busy");
  });

  it.each<[string, Signal]>([
    ["a live spinner beat", { kind: "screenLive", now: 2000 }],
    ["his message's user record", { kind: "transcriptRecord", record: "user", now: 2000 }],
    ["an assistant record", { kind: "transcriptRecord", record: "assistant", now: 2000 }],
    ["the bubble's delivery confirmation", { kind: "sendConfirmed", now: 2000 }],
  ])("%s is Claude Code's first sign", (_name, sign) => {
    const s = run([...send(1000), sign]);
    expect(s.inProgress).toBe(true);
    expect(s.sendUnconfirmed).toBe(false);
  });

  it("a null status (nothing on screen yet) keeps it unconfirmed", () => {
    const s = run([...send(1000), { kind: "screenStatus", status: null, now: 1500 }]);
    expect(s.sendUnconfirmed).toBe(true);
  });

  it("any end of the turn clears it (a refused write, the session's end)", () => {
    expect(run([...send(1000), { kind: "sendFailed", now: 1200 }]).sendUnconfirmed).toBe(false);
    expect(run([...send(1000), { kind: "sessionEnd", now: 1200 }]).sendUnconfirmed).toBe(false);
    expect(run([...send(1000), { kind: "externalEnd", how: "stranded", now: 1200 }]).sendUnconfirmed).toBe(false);
  });

  it("a send into a turn Claude Code is running joins it and stays confirmed", () => {
    const running = run([...send(1000), { kind: "screenStatus", status: crunching(1), now: 2000 }]);
    const s = run(send(3000, true), running);
    expect(s.sendUnconfirmed).toBe(false);
    expect(pane(s, 3100)).toBe("busy");
  });

  it("the header says 'sending', quietly, not 'working'", () => {
    const s = run(send(1000));
    const a = attentionState({ status: "ready", activity: turnMarks(s) as PaneActivity, menuOpen: false, seenAt: 0, now: 1500 });
    expect(a).toMatchObject({ kind: "quiet", label: "sending" });
    const working = run([{ kind: "screenStatus", status: crunching(1), now: 2000 }], s);
    const b = attentionState({ status: "ready", activity: turnMarks(working) as PaneActivity, menuOpen: false, seenAt: 0, now: 2100 });
    expect(b.kind).toBe("working");
  });

  it("review: a send into a turn Claude Code runs (the B811 drain, an external message) keeps it busy", () => {
    const running = run([...send(1000), { kind: "screenStatus", status: crunching(1), now: 2000 }]);
    // a localSend {midTurn:false} into the running turn restarts its clock, never the flag
    const s = run([{ kind: "localSend", now: 3000 }], running);
    expect(s.inProgress).toBe(true);
    expect(s.sendUnconfirmed).toBe(false);
    expect(pane(s, 3100)).toBe("busy");
    // a send after one Claude Code has not taken yet is unconfirmed too
    const again = run(send(5000), run(send(4000)));
    expect(again.sendUnconfirmed).toBe(true);
  });

  it("review: the guards count a send in flight as busy (busyOrSending)", () => {
    const s = run(send(1000));
    const marks = turnMarks(s) as PaneActivity;
    expect(derivePaneState("ready", marks, 1500)).toBe("ready");
    expect(busyOrSending("ready", marks, 1500)).toBe(true);
    expect(busyOrSending("ready", turnMarks(run([{ kind: "sendFailed", now: 1200 }], s)) as PaneActivity, 1500)).toBe(false);
  });
});

describe("B853 review - a stop while the send is unconfirmed", () => {
  it("is held, and Claude Code's first sign releases it (the flag clears with the turn running)", () => {
    const held = run([...send(1000), { kind: "sendStop", now: 1500 }]);
    expect(held.sendStopAt).toBe(1500);
    expect(turnMarks(held).sendStopAt).toBe(1500);
    const signed = run([{ kind: "screenStatus", status: crunching(1), now: 2000 }], held);
    expect(signed).toMatchObject({ inProgress: true, sendUnconfirmed: false, sendStopAt: 0 });
  });

  it("THE CASE: a held stop then a second send - the stop is dropped, not fired into the new message", () => {
    const held = run([...send(1000), { kind: "sendStop", now: 1500 }]);
    const b = run(send(60_000), held);
    expect(b).toMatchObject({ inProgress: true, sendUnconfirmed: true, sendStopAt: 0 });
    // and no tick ends B's turn for A's stop
    expect(run([{ kind: "tick", now: 60_000 + SEND_STOP_MS + 10 }], b).inProgress).toBe(true);
  });

  it("an Esc on a Sending… that never gets a sign ends the turn locally, quietly, after SEND_STOP_MS", () => {
    const held = run([...send(1000), { kind: "sendStop", now: 1500 }]);
    expect(reduce(held, { kind: "tick", now: 1500 + SEND_STOP_MS - 1 }).state.inProgress).toBe(true);
    const step = reduce(held, { kind: "tick", now: 1500 + SEND_STOP_MS });
    expect(step.state).toMatchObject({ inProgress: false, sendUnconfirmed: false, sendStopAt: 1500 }); // B877: kept for a late turn
    expect(step.effects).toEqual<Effect[]>([{ kind: "turnEnded", how: "sendStopped" }, { kind: "announceEnd", quiet: true }]);
    const now = 1500 + SEND_STOP_MS + 100;
    expect(pane(step.state, now)).toBe("ready");
    const a = attentionState({ status: "ready", activity: turnMarks(step.state) as PaneActivity, menuOpen: false, seenAt: 0, now });
    expect(a.kind).toBe("quiet");
    expect(a.label).toBe("idle");
  });

  it("B877: the stop outlives the quiet end - a late turn takes it, a new send, a failed one and time drop it", () => {
    const ended = run([...send(1000), { kind: "sendStop", now: 1500 }, { kind: "tick", now: 1500 + SEND_STOP_MS }]);
    expect(run([{ kind: "screenStatus", status: crunching(1), now: 11_500 }], ended)).toMatchObject({ inProgress: true, sendUnconfirmed: false, sendStopAt: 0 });
    expect(run([{ kind: "heartbeat", now: 9_000 }, { kind: "tick", now: 10_000 }], ended).sendStopAt).toBe(1500);
    expect(run(send(9_000), ended)).toMatchObject({ inProgress: true, sendUnconfirmed: true, sendStopAt: 0 });
    expect(run([{ kind: "sendFailed", now: 9_000 }], ended).sendStopAt).toBe(0);
    expect(run([{ kind: "tick", now: 1500 + SEND_STOP_KEPT_MS }], ended)).toMatchObject({ inProgress: false, sendStopAt: 0 });
  });

  it("a stop with no send in flight is not held", () => {
    const running = run([...send(1000), { kind: "screenStatus", status: crunching(1), now: 2000 }]);
    expect(run([{ kind: "sendStop", now: 2500 }], running).sendStopAt).toBe(0);
  });
});

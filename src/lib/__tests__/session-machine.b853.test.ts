// @vitest-environment jsdom
// B853 (QA run on Claude Code 2.1.332): a send made the pane "working" - a random verb, Mizar's own
// clock and "esc to interrupt" - before Claude Code had taken the message, so the next send went as
// a mid-turn one and Esc reached an idle Claude Code. Until Claude Code shows its first sign, the
// turn a send opened is `sendUnconfirmed` and the store's marks do not derive "busy".
import { describe, it, expect } from "vitest";
import { initialSessionState, reduce, turnMarks, type SessionState, type Signal } from "@/lib/session-machine";
import { derivePaneState, type PaneActivity } from "@/stores/paneActivityStore";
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
});

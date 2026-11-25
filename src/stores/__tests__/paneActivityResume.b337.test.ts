// B337 (Mac scenarios round 2, S3): a session resumed from the sidebar's Recent list read "working"
// for 4+ minutes while Claude Code sat idle at its prompt; only the next turn cleared it.
//
// The resume state says whether the history's last turn closed, and it only counts
// `system/turn_duration` as a close. MEASURED over 114 recent transcripts on this machine: a session
// whose last act was a local command (`/effort`, `/login`, `/plugin`) ends on the command's `user`
// records (`<local-command-caveat>`, `<command-name>`, `<local-command-stdout>`) with no
// `turn_duration`, so it read as "stops mid-turn" and `markResumed(.., false)` pinned the pane busy
// for the 10-minute cap. And a resume onto a CLOSED turn went the same way when one heartbeat landed
// just after the 4 s settle window (a slow start repainting late).
//
// After a resume nothing has shown a turn yet, so "a turn is running through the quiet gaps" needs
// a live sign: Claude Code's spinner ticks every second through a real turn (tool runs included).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  RESUME_QUIET_MS,
  derivePaneState,
  usePaneActivityStore,
} from "@/stores/paneActivityStore";
import { RESUME_CONFIRM_GAP_MS, RESUME_SETTLE_MS } from "@/lib/session-machine";
import { turnSignal } from "@/components/stream-view/pane-machine";

const TAB = "tab-b337";
const st = () => usePaneActivityStore.getState();
const state = (now = Date.now()) => derivePaneState("ready", st().byTab[TAB], now);

describe("B337 a resumed pane is busy only while Claude Code shows a turn", () => {
  beforeEach(() => {
    st().clear(TAB);
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-23T12:00:00.000Z"));
  });
  afterEach(() => vi.useRealTimers());

  it("a history read as open, with no spinner after it, settles to ready (not 10 minutes of working)", () => {
    turnSignal(TAB, { kind: "resumed", lastTurnClosed: false, now: Date.now() });
    expect(state()).toBe("busy");
    vi.advanceTimersByTime(RESUME_QUIET_MS + 1);
    expect(state()).toBe("ready");
    vi.advanceTimersByTime(4 * 60 * 1000);
    expect(state()).toBe("ready");
  });

  it("a turn really running after the resume stays busy while its spinner ticks", () => {
    turnSignal(TAB, { kind: "resumed", lastTurnClosed: false, now: Date.now() });
    for (let i = 0; i < 120; i++) {
      vi.advanceTimersByTime(1000);
      turnSignal(TAB, { kind: "heartbeat", now: Date.now() }); // the spinner's elapsed moves once a second
      expect(state()).toBe("busy");
    }
    // the turn ends: ready, and from here on the normal rules hold
    turnSignal(TAB, { kind: "transcriptRecord", record: "localCommand", now: Date.now() });
    vi.advanceTimersByTime(1500);
    expect(state()).toBe("ready");
  });

  it("one late heartbeat after the settle window of a closed history is not a 10-minute turn", () => {
    turnSignal(TAB, { kind: "resumed", lastTurnClosed: true, now: Date.now() });
    vi.advanceTimersByTime(RESUME_SETTLE_MS + 500);
    turnSignal(TAB, { kind: "heartbeat", now: Date.now() });
    expect(state()).toBe("busy");
    vi.advanceTimersByTime(RESUME_QUIET_MS + 1);
    expect(state()).toBe("ready");
  });

  it("the repaint inside the settle window leaves nothing behind once the window ends", () => {
    turnSignal(TAB, { kind: "resumed", lastTurnClosed: true, now: Date.now() });
    vi.advanceTimersByTime(200);
    turnSignal(TAB, { kind: "heartbeat", now: Date.now() });
    vi.advanceTimersByTime(RESUME_SETTLE_MS);
    expect(state()).toBe("ready");
  });

  it("his first send ends the resume reading: a turn's quiet tool gap is busy again", () => {
    turnSignal(TAB, { kind: "resumed", lastTurnClosed: true, now: Date.now() });
    vi.advanceTimersByTime(1000);
    turnSignal(TAB, { kind: "userInput", now: Date.now() });
    turnSignal(TAB, { kind: "heartbeat", now: Date.now() });
    vi.advanceTimersByTime(RESUME_QUIET_MS + 5000); // a Bash run with no stream events
    expect(state()).toBe("busy");
  });

  // Review M1: the short cap lasts only until real work confirms the resume.
  it("a confirmed resume (a moving spinner) then a 30 s quiet gap stays busy", () => {
    turnSignal(TAB, { kind: "resumed", lastTurnClosed: false, now: Date.now() });
    vi.advanceTimersByTime(RESUME_SETTLE_MS + 100);
    turnSignal(TAB, { kind: "heartbeat", now: Date.now() });
    vi.advanceTimersByTime(RESUME_CONFIRM_GAP_MS);
    turnSignal(TAB, { kind: "heartbeat", now: Date.now() });
    expect(st().byTab[TAB]!.resumeUnconfirmed).toBe(false);
    vi.advanceTimersByTime(30_000); // a foreground shell command with no heartbeat
    expect(state()).toBe("busy");
  });

  it("the repaint's heartbeats right after the resume do not confirm it", () => {
    turnSignal(TAB, { kind: "resumed", lastTurnClosed: false, now: Date.now() });
    vi.advanceTimersByTime(200);
    turnSignal(TAB, { kind: "heartbeat", now: Date.now() });
    vi.advanceTimersByTime(1300);
    turnSignal(TAB, { kind: "heartbeat", now: Date.now() });
    expect(st().byTab[TAB]!.resumeUnconfirmed).toBe(true);
    vi.advanceTimersByTime(RESUME_QUIET_MS + 1);
    expect(state()).toBe("ready");
  });

  it("an unconfirmed resume waiting on a background agent stays busy", () => {
    turnSignal(TAB, { kind: "resumed", lastTurnClosed: false, now: Date.now() });
    st().setBackgroundRunning(TAB, 1, 1);
    vi.advanceTimersByTime(RESUME_QUIET_MS + 30_000);
    expect(state()).toBe("busy");
  });

  it("an unconfirmed resume with the 'Waiting for 1 background agent' row up stays busy", () => {
    turnSignal(TAB, { kind: "resumed", lastTurnClosed: false, now: Date.now() });
    st().setQuietExpected(TAB, true);
    vi.advanceTimersByTime(RESUME_QUIET_MS + 30_000);
    expect(state()).toBe("busy");
    st().setQuietExpected(TAB, false); // the row went away with no turn on screen
    expect(state()).toBe("ready");
  });

  it("a restore that lands after his send does not re-arm the resume reading (N1)", () => {
    turnSignal(TAB, { kind: "userInput", now: Date.now() });
    turnSignal(TAB, { kind: "heartbeat", now: Date.now() });
    turnSignal(TAB, { kind: "resumed", lastTurnClosed: false, now: Date.now() });
    expect(st().byTab[TAB]!.resumeUnconfirmed).toBeFalsy();
    vi.advanceTimersByTime(RESUME_QUIET_MS + 5000);
    expect(state()).toBe("busy");
  });

  it("a fresh (not resumed) pane keeps the old rule", () => {
    turnSignal(TAB, { kind: "userInput", now: Date.now() });
    turnSignal(TAB, { kind: "heartbeat", now: Date.now() });
    vi.advanceTimersByTime(RESUME_QUIET_MS + 5000);
    expect(state()).toBe("busy");
  });
});

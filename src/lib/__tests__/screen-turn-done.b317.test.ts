// B317 (Mac QA run, Claude Code 2.1.309, C01 / C04 / C43): Claude Code's done line was on its
// screen and it sat idle, while the pane kept a spinner and "working" for 2-5 s - Claude Code
// writes the turn's closing reply and `turn_duration` to the transcript seconds after it repaints.
// The screen's done line ends the turn; the transcript's late records do not re-open it, and its
// `result` does not announce the end twice.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findScreenTurnDone, screenEndsTurn } from "@/lib/screen-turn-done";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { derivePaneState, usePaneActivityStore } from "@/stores/paneActivityStore";
import { SCREEN_END_HOLD_MS, owedResultsAt, resultOwedNow, screenEndHeldAt, type Signal } from "@/lib/session-machine";
import { owedResult, turnSignal } from "@/components/stream-view/pane-machine";

const RULE = "─".repeat(120);
const EFFORT = " ".repeat(90) + "◐ medium · /effort";
// MEASURED: the Mac QA run's C01 screen at the moment the pane still spun (rows 11-49, 200x50)
const IDLE = [
  "⏺ I ran echo qa > note-a.txt. It finished with no output and no errors.",
  "",
  "✻ Baked for 3s · done 3:34 PM",
  ...Array(30).fill(""),
  EFFORT,
  RULE,
  "❯ ",
  RULE,
  "  ⏸ manual mode on · ? for shortcuts",
];

describe("B317 findScreenTurnDone", () => {
  it("reads the done line that is the last thing above the prompt box", () => {
    expect(findScreenTurnDone(IDLE)).toBe("✻ Baked for 3s · done 3:34 PM");
  });

  it("reads the 24-hour and minutes shapes", () => {
    expect(findScreenTurnDone(["✻ Sautéed for 26m 11s · done 12:57", "", RULE, "❯ ", RULE])).toBe(
      "✻ Sautéed for 26m 11s · done 12:57",
    );
  });

  it("an old done line with his prompt or new work below it is not the turn's end", () => {
    const sent = ["✻ Baked for 3s · done 3:34 PM", "", "❯ run the tests", "", RULE, "❯ ", RULE];
    expect(findScreenTurnDone(sent)).toBeNull();
    const working = ["✻ Baked for 3s · done 3:34 PM", "", "⏺ Bash(pnpm test)", "  ⎿  Running…", "", RULE, "❯ ", RULE];
    expect(findScreenTurnDone(working)).toBeNull();
  });

  it("review S3: a suffix after the time (a background shell still running), MEASURED 2.1.284", () => {
    const fixture = readFileSync(join(__dirname, "../tui-fixtures/echoed-numbered-list-2.1.284.txt"), "utf8");
    const row = fixture.split("\n").find((l) => l.includes("· done 15:00"))!;
    expect(row).toBe("✻ Brewed for 1s · done 15:00 · 1 shell still running");
    expect(findScreenTurnDone([row, "", RULE, "❯ ", RULE])).toBe(row);
  });

  it("review S4: the verb-less short turn and the locale's clock shapes", () => {
    for (const row of ["✻ done 12:56", "✻ Baked for 3s · done 3.34 p.m.", "✻ Baked for 3s · done 3:34 pm", "✻ Baked for 3s · DONE 3:34 PM"]) {
      expect(findScreenTurnDone([row, "", RULE, "❯ ", RULE])).toBe(row);
    }
  });

  it("no prompt box on screen (a menu, a full-screen view) = nothing", () => {
    expect(findScreenTurnDone(["✻ Baked for 3s · done 3:34 PM", "", " 1. Yes", " 2. No"])).toBeNull();
  });

  it("the model's own prose that mentions a done time is not a done line", () => {
    expect(findScreenTurnDone(["⏺ The build ran for 3s · done 3:34 PM", "", RULE, "❯ ", RULE])).toBeNull();
  });
});

describe("B317 screenEndsTurn", () => {
  const row = "✻ Baked for 3s · done 3:34 PM";
  it("ends an open turn whose spinner was seen", () => {
    expect(screenEndsTurn({ doneRow: row, turnInProgress: true, turnStartedAt: 100, spinnerTurn: 100, parserClosedTurn: null })).toBe(true);
  });
  it("not a send whose spinner has not been drawn yet (the old done line is still on screen)", () => {
    expect(screenEndsTurn({ doneRow: row, turnInProgress: true, turnStartedAt: 200, spinnerTurn: 100, parserClosedTurn: null })).toBe(false);
    expect(screenEndsTurn({ doneRow: row, turnInProgress: true, turnStartedAt: 200, spinnerTurn: null, parserClosedTurn: null })).toBe(false);
  });
  it("not with no done row, and not on a pane that never saw a spinner", () => {
    expect(screenEndsTurn({ doneRow: null, turnInProgress: true, turnStartedAt: 100, spinnerTurn: 100, parserClosedTurn: null })).toBe(false);
    expect(screenEndsTurn({ doneRow: row, turnInProgress: false, turnStartedAt: null, spinnerTurn: null, parserClosedTurn: null })).toBe(false);
  });
  it("review S1: the done row that was on screen when the spinner came never ends the turn", () => {
    expect(screenEndsTurn({ doneRow: row, turnInProgress: true, turnStartedAt: 100, spinnerTurn: 100, parserClosedTurn: null, armDoneRow: row })).toBe(false);
    expect(screenEndsTurn({ doneRow: row, turnInProgress: true, turnStartedAt: 100, spinnerTurn: 100, parserClosedTurn: null, armDoneRow: "✻ Baked for 3s · done 3:30 PM" })).toBe(true);
  });
  it("review S2: never during a compaction (B181: it ends quietly)", () => {
    // MEASURED (tui-fixtures/compact-progress.txt): the compaction's spinner is Claude Code's progress row
    expect(screenEndsTurn({ doneRow: row, turnInProgress: true, turnStartedAt: 100, spinnerTurn: 100, parserClosedTurn: null, compacting: true })).toBe(false);
  });
  it("a spinner-armed turn its spinner's leaving closed still owes the header its end", () => {
    expect(screenEndsTurn({ doneRow: row, turnInProgress: false, turnStartedAt: null, spinnerTurn: 100, parserClosedTurn: 100 })).toBe(true);
    // a turn its `result` ended is not ended again
    expect(screenEndsTurn({ doneRow: row, turnInProgress: false, turnStartedAt: null, spinnerTurn: 100, parserClosedTurn: null })).toBe(false);
  });
});

// E27: the store's turn marks are the pane machine's sinks: the store is driven by turn signals.
describe("B317 the store: a screen-seen turn end holds against the transcript's late records", () => {
  let [TAB, tabs, rows] = ["", 0, 0];
  const st = () => usePaneActivityStore.getState();
  const now = () => Date.now();
  const sig = (s: Record<string, unknown> & { kind: Signal["kind"] }) => turnSignal(TAB, { now: now(), ...s } as Signal);
  /** Claude Code's spinner, then a new done row under it: the screen ends the turn. */
  const screenEnd = () => {
    sig({ kind: "screenStatus", status: { verb: "Baking", detail: "1s · esc to interrupt", activity: null, activityDetail: null, tip: null } });
    sig({ kind: "screenDoneRow", doneRow: `✻ Baked for 1s · done 3:${10 + rows++} PM` });
  };
  const record = (record: "assistant" | "result" | "localCommand") => sig({ kind: "transcriptRecord", record });
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    TAB = `tab-b317-${tabs++}`;
    sig({ kind: "userInput" });
    sig({ kind: "heartbeat" });
    vi.advanceTimersByTime(1000);
    sig({ kind: "screenLive" });
  });
  afterEach(() => {
    st().clear(TAB);
    vi.useRealTimers();
  });

  it("the screen end reads ready at once, and announces the end once", () => {
    expect(derivePaneState("ready", st().byTab[TAB], now())).toBe("busy");
    vi.advanceTimersByTime(500);
    screenEnd();
    const endAt = st().byTab[TAB]!.lastEndTurnTs;
    expect(endAt).toBe(now());
    expect(derivePaneState("ready", st().byTab[TAB], now())).toBe("ready");
    // the closing reply lands 300 ms later: no new turn
    vi.advanceTimersByTime(300);
    record("assistant");
    expect(derivePaneState("ready", st().byTab[TAB], now())).toBe("ready");
    // the `result` 2 s later is owed: taken down, the end does not move (one "turn done", the
    // "your turn" clock kept), the B158 artifact reload still runs (endSeq)
    vi.advanceTimersByTime(2000);
    const seq = st().byTab[TAB]!.endSeq ?? 0;
    expect(owedResult(record("result"))).toBe(true);
    expect(st().byTab[TAB]!.lastEndTurnTs).toBe(endAt);
    expect(st().byTab[TAB]!.endSeq).toBe(seq + 1);
    expect(screenEndHeldAt(st().byTab[TAB], now())).toBe(false);
    expect(resultOwedNow(st().byTab[TAB], now())).toBe(false);
    expect(derivePaneState("ready", st().byTab[TAB], now())).toBe("ready");
    // a second result is not owed
    expect(owedResult(record("result"))).toBe(false);
  });

  it("review M1: the next turn starts before A's result; A's result does not end it", () => {
    screenEnd();
    const endA = st().byTab[TAB]!.lastEndTurnTs;
    // the tray drains B 200 ms later, then B's spinner beats
    vi.advanceTimersByTime(200);
    sig({ kind: "userInput" });
    vi.advanceTimersByTime(400);
    sig({ kind: "screenLive" });
    expect(screenEndHeldAt(st().byTab[TAB], now())).toBe(false);
    expect(resultOwedNow(st().byTab[TAB], now())).toBe(true);
    expect(derivePaneState("ready", st().byTab[TAB], now())).toBe("busy");
    // A's late `result`: owed - B keeps running, no end moves
    vi.advanceTimersByTime(1500);
    expect(owedResult(record("result"))).toBe(true);
    expect(st().byTab[TAB]!.lastEndTurnTs).toBe(endA);
    expect(derivePaneState("ready", st().byTab[TAB], now())).toBe("busy");
    // B's own result ends B
    expect(owedResult(record("result"))).toBe(false);
    expect(st().byTab[TAB]!.lastEndTurnTs).toBe(now());
    expect(derivePaneState("ready", st().byTab[TAB], now())).toBe("ready");
  });

  it("re-check: each owed result expires 30 s after its OWN screen end, the oldest is taken first", () => {
    // three screen-ended turns 20 s apart whose results never come
    screenEnd();
    const first = now();
    for (let k = 0; k < 2; k++) {
      vi.advanceTimersByTime(20_000);
      sig({ kind: "screenLive" });
      screenEnd();
    }
    // at +40 s the first has expired, the two later ones are owed
    expect(owedResultsAt(st().byTab[TAB], now())).toEqual([first + 20_000, first + 40_000]);
    expect(owedResult(record("result"))).toBe(true);
    expect(owedResultsAt(st().byTab[TAB], now())).toEqual([first + 40_000]);
    // 30 s after the last screen end nothing is owed: a later turn that did not end on the screen
    // (a question-card pause) gets its result as a real turn end
    vi.advanceTimersByTime(SCREEN_END_HOLD_MS);
    sig({ kind: "userInput" });
    sig({ kind: "screenLive" });
    expect(owedResult(record("result"))).toBe(false);
    expect(st().byTab[TAB]!.lastEndTurnTs).toBe(now());
    expect(derivePaneState("ready", st().byTab[TAB], now())).toBe("ready");
  });

  it("an owed result expires with the hold", () => {
    screenEnd();
    vi.advanceTimersByTime(SCREEN_END_HOLD_MS + 1);
    expect(owedResult(record("result"))).toBe(false);
  });

  it("a live spinner beat or his send after the screen end is a new turn", () => {
    screenEnd();
    vi.advanceTimersByTime(400);
    sig({ kind: "screenLive" });
    expect(derivePaneState("ready", st().byTab[TAB], now())).toBe("busy");
    expect(screenEndHeldAt(st().byTab[TAB], now())).toBe(false);

    record("localCommand"); // a turn end of the launcher's own
    screenEnd(); // the turn is already over: nothing moves
    expect(screenEndHeldAt(st().byTab[TAB], now())).toBe(false);
    sig({ kind: "screenLive" });
    screenEnd();
    vi.advanceTimersByTime(100);
    sig({ kind: "userInput" });
    sig({ kind: "heartbeat" });
    expect(derivePaneState("ready", st().byTab[TAB], now())).toBe("busy");
  });

  it("the hold expires: a record long after the screen end counts again", () => {
    screenEnd();
    vi.advanceTimersByTime(SCREEN_END_HOLD_MS + 1);
    record("assistant");
    expect(derivePaneState("ready", st().byTab[TAB], now())).toBe("busy");
  });

  it("a turn that just ended is not busy for another 500 ms (no stale header word)", () => {
    record("localCommand");
    expect(derivePaneState("ready", st().byTab[TAB], now())).toBe("ready");
    // a header rendering with a shared clock a moment behind
    expect(derivePaneState("ready", st().byTab[TAB], now() - 300)).toBe("ready");
  });
});

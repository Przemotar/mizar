// @vitest-environment jsdom
//
// B228 (report 2026-10-18): the stuck-turn banner showed while Claude Code's own row counted a long
// shell command. Not reproduced; the first banner of a turn saves the hidden buffer's screen and the
// status parser's verdict, so the next report carries the evidence.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook } from "@testing-library/react";

const save = vi.fn((_label: string, _content: string) => Promise.resolve("/mock/captures/x.txt"));
vi.mock("@/lib/tauri", () => ({ savePtyCapture: (l: string, c: string) => save(l, c) }));
vi.mock("@/lib/pty-auto-write", () => ({ ptyClearInputLine: vi.fn(() => Promise.resolve()) }));

import { useTurnWatchdog } from "../stream-view/use-turn-watchdog";
import { turnSignal } from "../stream-view/pane-machine";
import { registerScreenReader } from "@/lib/pty-screen-registry";
import type { Tab } from "@/stores/tabsStore";

const SID = "abcdef12-0000-0000-0000-000000000000";

function mount(quietExpected = false) {
  const refs = { turnInProgressRef: { current: true } };
  // the watchdog's clock is the turn owner's: the stream speaks now
  turnSignal("t1", { kind: "streamActivity", now: Date.now() });
  const setStuckTurn = vi.fn();
  renderHook(() =>
    useTurnWatchdog({
      tab: { tabId: "t1" } as Tab,
      sessionId: SID,
      appendSystemMsg: vi.fn(),
      setStuckTurn,
      setPtyActivity: vi.fn(),
      ...refs,
      quietExpectedRef: { current: quietExpected },
    }),
  );
  return { refs, setStuckTurn };
}

describe("B228: the stuck-turn banner saves what the hidden buffer showed", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    save.mockClear();
  });
  afterEach(() => vi.useRealTimers());

  it("captures the screen and the parsed status once per stuck stretch", () => {
    const off = registerScreenReader(SID, () => ({
      lines: ["● Running 1 shell command · 3m 10s…", "", "✻ Actioning… (11m 43s · ↓ 23.3k tokens)"],
      dimRows: [false, false, false],
    }));
    const { setStuckTurn } = mount();
    vi.advanceTimersByTime(126_000);
    expect(setStuckTurn).toHaveBeenLastCalledWith(true);
    expect(save).toHaveBeenCalledTimes(1);
    const [label, content] = save.mock.calls[0];
    expect(label).toBe("stuck-abcdef12");
    expect(content).toContain('"verb":"Actioning"');
    expect(content).toContain("Running 1 shell command");

    // still stuck: no second file
    vi.advanceTimersByTime(30_000);
    expect(save).toHaveBeenCalledTimes(1);

    // activity resumes, then a second silence: one more capture
    turnSignal("t1", { kind: "streamActivity", now: Date.now() });
    vi.advanceTimersByTime(3_000);
    vi.advanceTimersByTime(126_000);
    expect(save).toHaveBeenCalledTimes(2);
    off();
  });
});

// B228 (captures of 2026-10-19): six with a question card up, one with Claude Code waiting for a
// background agent - silence those explain is not a stuck turn. FAILS BEFORE: all seven flagged.
describe("B228: silence a card or background work explains is not stuck", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    save.mockClear();
  });
  afterEach(() => vi.useRealTimers());

  it("a card on screen or a background job running: no banner, no capture", () => {
    const { setStuckTurn } = mount(true);
    vi.advanceTimersByTime(126_000);
    expect(setStuckTurn).not.toHaveBeenCalledWith(true);
    expect(save).not.toHaveBeenCalled();
  });

  it("Claude Code's own 'Waiting for 1 background agent to finish' row: no banner", () => {
    const off = registerScreenReader(SID, () => ({
      lines: ["  Thought for 4s, ran 1 shell command", "", "✻ Waiting for 1 background agent to finish", ""],
      dimRows: [false, false, false, false],
    }));
    const { setStuckTurn } = mount();
    vi.advanceTimersByTime(126_000);
    expect(setStuckTurn).not.toHaveBeenCalledWith(true);
    expect(save).not.toHaveBeenCalled();
    off();
  });
});

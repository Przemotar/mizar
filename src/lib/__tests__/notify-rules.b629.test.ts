// @vitest-environment jsdom
//
// B629 (E20: B629 variant 2, every turn end gated): no first sighting, a grace a woken turn cancels,
// the events he turned off, the in-app notice for a session not on screen.
import { afterEach, describe, expect, it } from "vitest";
import { eventNotifies, inAppNotice, sawLiveWork, turnStillEnded, DEFAULT_NOTIFY_ON } from "@/lib/notify-rules";
import { DEFAULT_ATTENTION_SETTINGS, loadAttentionSettings, saveAttentionSettings, shouldNotify } from "@/lib/attention";
import type { PaneActivity } from "@/stores/paneActivityStore";

const act = (p: Partial<PaneActivity>): PaneActivity => ({ lastActivityTs: 0, lastEndTurnTs: 0, lastUserInputTs: 0, ...p }) as PaneActivity;

afterEach(() => localStorage.clear());

describe("B629 first sighting", () => {
  const mounted = 1_000;
  it("a session first seen finished (app start, take over, resumed history) is not news", () => {
    expect(sawLiveWork(act({ lastActivityTs: 900, lastEndTurnTs: 900 }), mounted)).toBe(false);
    // a take over that finds a finished turn: the end arrives after the mount, the work did not
    expect(sawLiveWork(act({ lastActivityTs: 1_200, lastEndTurnTs: 1_200 }), mounted)).toBe(false);
    expect(sawLiveWork(undefined, mounted)).toBe(false);
  });
  it("a turn seen running, or his own message, after the mount is", () => {
    expect(sawLiveWork(act({ lastActivityTs: 1_500, lastEndTurnTs: 900 }), mounted)).toBe(true);
    expect(sawLiveWork(act({ lastUserInputTs: 1_100 }), mounted)).toBe(true);
  });
});

describe("B629 the grace before a turn counts as done", () => {
  it("the turn is still over: nothing came after its end and no subagent runs", () => {
    expect(turnStillEnded(5_000, act({ lastActivityTs: 5_000, lastEndTurnTs: 5_000 }))).toBe(true);
  });
  it("a subagent or background job woke it, a later end replaced it, or a subagent still runs: dropped", () => {
    expect(turnStillEnded(5_000, act({ lastActivityTs: 6_000, lastEndTurnTs: 5_000 }))).toBe(false);
    expect(turnStillEnded(5_000, act({ lastActivityTs: 8_000, lastEndTurnTs: 8_000 }))).toBe(false);
    expect(turnStillEnded(5_000, act({ lastActivityTs: 5_000, lastEndTurnTs: 5_000, backgroundAgents: 1 }))).toBe(false);
  });
});

describe("B629 which events notify", () => {
  it("by default every event but a subagent's report (its parent's turn picks it up); the quota always", () => {
    expect(eventNotifies("turn_done", DEFAULT_NOTIFY_ON)).toBe(true);
    expect(eventNotifies("decision", DEFAULT_NOTIFY_ON)).toBe(true);
    expect(eventNotifies("error", DEFAULT_NOTIFY_ON)).toBe(true);
    expect(eventNotifies("worker_done", DEFAULT_NOTIFY_ON)).toBe(false);
    expect(eventNotifies("quota", { decision: false, turn_done: false, error: false, worker_done: false })).toBe(true);
  });
  it("an event he turned off makes no toast; its sound keeps its own policy", () => {
    const base = { event: "turn_done" as const, windowFocused: false, paneActive: false, paneMuted: false, lastDesktopTs: 0, now: 100_000 };
    const off = { ...DEFAULT_ATTENTION_SETTINGS, notifyOn: { ...DEFAULT_NOTIFY_ON, turn_done: false } };
    expect(shouldNotify({ ...base, settings: off })).toEqual({ sound: true, desktop: false });
    expect(shouldNotify({ ...base, settings: DEFAULT_ATTENTION_SETTINGS }).desktop).toBe(true);
  });
  it("the settings keep what he picked and fall back for what is missing or wrong", () => {
    saveAttentionSettings({ ...DEFAULT_ATTENTION_SETTINGS, graceMs: 10_000, skipFirstSighting: false, notifyOn: { ...DEFAULT_NOTIFY_ON, worker_done: true } });
    const s = loadAttentionSettings();
    expect([s.graceMs, s.skipFirstSighting, s.notifyOn.worker_done, s.clearOnOpen]).toEqual([10_000, false, true, true]);
    localStorage.setItem("cl-attention-v2", JSON.stringify({ soundPolicy: "always", graceMs: 7 }));
    expect(loadAttentionSettings().graceMs).toBe(5_000);
  });
});

describe("B629 the in-app notice", () => {
  const c = { windowFocused: true, paneOnScreen: false, event: "turn_done" as const, enabled: true };
  it("Mizar in front and the session not on screen: a notice", () => {
    expect(inAppNotice(c)).toBe(true);
    expect(inAppNotice({ ...c, event: "decision" })).toBe(true);
  });
  it("a pane in the grid, Mizar in the background (the toast speaks), or the switch off: none", () => {
    expect(inAppNotice({ ...c, paneOnScreen: true })).toBe(false);
    expect(inAppNotice({ ...c, windowFocused: false })).toBe(false);
    expect(inAppNotice({ ...c, enabled: false })).toBe(false);
    expect(inAppNotice({ ...c, event: "worker_done" })).toBe(false);
  });
});

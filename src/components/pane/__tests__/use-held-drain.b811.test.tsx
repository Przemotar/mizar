// @vitest-environment jsdom
//
// B811 (report 2026-12-03-1133): a message taken back from another window's session waited in the tray
// as "sends by itself once the session has started" through a whole running turn. FAILS BEFORE: the
// drain went only when the pane was ready, so a session at work held it to the turn's end.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, cleanup } from "@testing-library/react";

const sent: string[] = [];
const signals: Array<{ kind: string; midTurn?: boolean }> = [];
vi.mock("@/lib/lost-terminal", () => ({ sendOrReattach: (_tab: string, _sid: string, item: { text: string }) => sent.push(item.text) }));
vi.mock("@/components/stream-view/pane-machine", () => ({ turnSignal: (_tab: string, s: { kind: string; midTurn?: boolean }) => signals.push(s) }));
vi.mock("@/lib/composer-send", () => ({ sendThroughComposer: () => false }));

import { useHeldDrain } from "../use-held-drain";
import { useQueueStore } from "@/stores/queueStore";
import type { Tab } from "@/stores/tabsStore";

const tab = { tabId: "t1", session: { session_id: "s1" } } as unknown as Tab;
const run = (paneState: string, resultsOwed = 0, menuOpen = false) =>
  renderHook(() => useHeldDrain({ tab, paneState, menuOpen, resultsOwed, setOrphanedQueue: () => {} }));

describe("B811: a message held only for the start goes while the session works", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    sent.length = 0;
    signals.length = 0;
    useQueueStore.setState({ byTab: {} });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("taken back into a busy session, it is written at once, as a mid-turn message", () => {
    useQueueStore.getState().push("t1", "the long message", "s1", undefined, undefined, true, true);
    run("busy", 1);
    vi.advanceTimersByTime(250);
    expect(sent).toEqual(["the long message"]);
    expect(signals).toContainEqual(expect.objectContaining({ kind: "userInput", midTurn: true }));
    expect(useQueueStore.getState().get("t1")).toHaveLength(0);
  });

  it("a message held for the turn's end still waits for ready", () => {
    useQueueStore.getState().push("t1", "after this turn", "s1");
    run("busy");
    vi.advanceTimersByTime(250);
    expect(sent).toEqual([]);
  });

  it("a new session's start-up wait still waits for ready (busy is its boot output too)", () => {
    useQueueStore.getState().push("t1", "first message", "s1", undefined, undefined, true);
    run("busy");
    vi.advanceTimersByTime(250);
    expect(sent).toEqual([]);
  });

  it("a slash command held for the start waits for ready too, and nothing goes into an open menu", () => {
    useQueueStore.getState().push("t1", "/compact", "s1", undefined, undefined, true, true);
    const first = run("busy");
    vi.advanceTimersByTime(250);
    expect(sent).toEqual([]);
    first.unmount();
    useQueueStore.setState({ byTab: {} });
    useQueueStore.getState().push("t1", "words", "s1", undefined, undefined, true, true);
    run("busy", 0, true);
    vi.advanceTimersByTime(250);
    expect(sent).toEqual([]);
  });

  it("while the session still spawns nothing goes", () => {
    useQueueStore.getState().push("t1", "words", "s1", undefined, undefined, true, true);
    run("spawning");
    vi.advanceTimersByTime(250);
    expect(sent).toEqual([]);
  });
});

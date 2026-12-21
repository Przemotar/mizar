// @vitest-environment jsdom
//
// B876 B880 B881 B882 (code review 2026-12-21): since B853 a message Claude Code has not taken yet leaves
// the pane "ready", and four writers went by that word: the drain of held messages, a subagent's own
// view, Remote control, and (the other way round, without an end) the guards of a close and an update.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue([]) }));
const writeSession = vi.fn(async (_sid: string, _data: string) => {});
vi.mock("@/lib/tauri", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  writeSession: (sid: string, data: string) => writeSession(sid, data),
}));
const deliverToSubagent = vi.fn(async () => ({ ok: true as const, delivered: true }));
vi.mock("@/lib/subagent-direct", async (orig) => ({ ...(await orig<Record<string, unknown>>()), deliverToSubagent: () => deliverToSubagent() }));
const drained: string[] = [];
let drainFails: string | null = null;
vi.mock("@/lib/lost-terminal", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  sendOrReattach: (_tab: string, _sid: string, item: { text: string }, failed: (e: unknown) => void) => {
    drained.push(item.text);
    if (drainFails) failed(drainFails);
  },
}));

import { PaneInput } from "../pane-input/PaneInput";
import { useHeldDrain } from "../pane/use-held-drain";
import { joinRemoteControl } from "@/lib/remote-control";
import { shouldSleep } from "@/lib/idle-detach";
import { relayMessage } from "@/lib/subagent-relay";
import { busyOrSending, derivePaneState, usePaneActivityStore, writeState, type PaneActivity } from "@/stores/paneActivityStore";
import { useQueueStore } from "@/stores/queueStore";
import type { Tab } from "@/stores/tabsStore";
import { resetStoresBetweenTests } from "@/__tests__/helpers/reset-stores";

resetStoresBetweenTests(usePaneActivityStore, useQueueStore);

const T0 = 1_000_000;
const tab = { tabId: "t1", agentId: "alpha", label: "alpha", status: "ready", overrides: {}, session: { session_id: "s1", spawned_at: "x", working_dir: "/tmp", agent_id: "alpha" } } as unknown as Tab;
/** A message sent at `at`, no sign of it yet; Claude Code still redraws its screen (the activity moves). */
const sending = (at: number, seen = at): PaneActivity => ({ lastActivityTs: seen, lastEndTurnTs: at - 60_000, lastUserInputTs: at, sendUnconfirmed: true });
const over = (at: number): PaneActivity => ({ lastActivityTs: at, lastEndTurnTs: at, lastUserInputTs: at - 500, sendUnconfirmed: false });

beforeEach(() => {
  drained.length = 0;
  writeSession.mockClear();
  deliverToSubagent.mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("B876: held messages and a message still being sent", () => {
  const drain = (first: PaneActivity) =>
    renderHook(({ a, now }: { a: PaneActivity; now: number }) => useHeldDrain({ tab, paneState: writeState("ready", a, now), menuOpen: false, resultsOwed: 0, setOrphanedQueue: () => {} }), {
      initialProps: { a: first, now: T0 + 300 },
    });

  it("(a) a held message does not go on top of one Claude Code has not taken; (b) it goes when that send ends with no turn", () => {
    vi.useFakeTimers();
    useQueueStore.getState().push("t1", "after /compact", "s1");
    const h = drain(sending(T0));
    vi.advanceTimersByTime(1_000);
    expect(drained).toEqual([]);
    h.rerender({ a: over(T0 + 1_500), now: T0 + 1_600 }); // refused by a hook: no turn was ever seen
    vi.advanceTimersByTime(1_000);
    expect(drained).toEqual(["after /compact"]);
  });

  it("(c) nor in the moment between Claude Code taking the message and its turn's first beat", () => {
    vi.useFakeTimers();
    useQueueStore.getState().push("t1", "the one after", "s1");
    const h = drain(sending(T0));
    const taken: PaneActivity = { ...over(T0 - 1_000), lastUserInputTs: T0, sendTakenAt: T0 + 400 };
    h.rerender({ a: taken, now: T0 + 400 });
    vi.advanceTimersByTime(1_000);
    expect(drained).toEqual([]);
    // the turn runs, then ends: now it goes
    h.rerender({ a: { ...taken, lastActivityTs: T0 + 900 }, now: T0 + 1_000 });
    vi.advanceTimersByTime(1_000);
    expect(drained).toEqual([]);
    h.rerender({ a: { ...taken, lastActivityTs: T0 + 2_000, lastEndTurnTs: T0 + 2_000 }, now: T0 + 2_100 });
    vi.advanceTimersByTime(1_000);
    expect(drained).toEqual(["the one after"]);
    // one that opens no turn holds the next only for a moment
    expect(writeState("ready", taken, T0 + 3_500)).toBe("ready");
    expect(writeState("ready", undefined, T0)).toBe("ready"); // a pane with nothing noted yet
  });

  it("B877: one he stopped before it was written goes back to the box, not into the queue again", () => {
    vi.useFakeTimers();
    const boxed: string[] = [];
    const onInsert = (e: Event) => boxed.push((e as CustomEvent<{ content: string }>).detail.content);
    window.addEventListener("lc-insert-prompt", onInsert);
    drainFails = "stopped before it was sent";
    useQueueStore.getState().push("t1", "held words", "s1");
    drain(over(T0));
    vi.advanceTimersByTime(5_000);
    window.removeEventListener("lc-insert-prompt", onInsert);
    drainFails = null;
    expect(drained).toEqual(["held words"]);
    expect(boxed).toEqual(["held words"]);
    expect(useQueueStore.getState().get("t1")).toHaveLength(0);
  });

  it("the pane's own word stays 'ready' (B853)", () => {
    expect(derivePaneState("ready", sending(T0), T0 + 300)).toBe("ready");
    expect(writeState("ready", sending(T0), T0 + 300)).toBe("busy");
  });
});

describe("B880: a message typed in a subagent's view", () => {
  const type = async (a: PaneActivity | null) => {
    if (a) usePaneActivityStore.setState({ byTab: { t1: a } });
    const target = { parentSessionId: "s1", agentId: "a1", title: "Build", agentType: "general-purpose" };
    render(<PaneInput tab={tab} relayTo={target} />);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "stop now" } });
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    return relayMessage(target, "stop now");
  };

  it("takes the relay while a message to the main session is being sent, never its keyboard", async () => {
    const words = await type(sending(Date.now()));
    await vi.waitFor(() => expect(writeSession).toHaveBeenCalledWith("s1", words));
    expect(deliverToSubagent).not.toHaveBeenCalled();
  });

  it("goes straight into the subagent's view otherwise", async () => {
    await type(null);
    await vi.waitFor(() => expect(deliverToSubagent).toHaveBeenCalledTimes(1));
    expect(writeSession).not.toHaveBeenCalled();
  });
});

describe("B881: Remote control", () => {
  it("does not write its command into a message still being sent", async () => {
    usePaneActivityStore.setState({ byTab: { t1: sending(Date.now()) } });
    expect(await joinRemoteControl(tab as never)).toBe("Available when the turn has ended");
    expect(writeSession).not.toHaveBeenCalled();
  });
});

describe("B882: a message Claude Code never took", () => {
  const M = 60_000;
  it("holds the guards for ten minutes from the send, then no more", () => {
    // the screen redrew a second ago: only the send's own time counts
    expect(busyOrSending("ready", sending(T0, T0 + 9 * M), T0 + 9 * M)).toBe(true);
    expect(busyOrSending("ready", sending(T0, T0 + 11 * M), T0 + 11 * M)).toBe(false);
  });

  it("a docked pane does not let its session go while a message is being sent", () => {
    const docked = { ...tab, minimized: true } as Tab;
    const facts = { now: T0 + 5 * M, dockedAt: 0, menuOpen: false, queued: 0, activity: sending(T0) };
    expect(shouldSleep(docked, facts as never, 1)).toBe(false);
    expect(shouldSleep(docked, { ...facts, activity: over(T0) } as never, 1)).toBe(true); // the control: nothing in flight
  });
});

// @vitest-environment jsdom
// E20 / B682 + B683 (his reports 2026-11-27 23:42 and 2026-11-28 00:35): the status line, the
// sidebar and the composer's cold line read one clock of the last request; a long turn's model
// calls keep the cache warm, and an old seed never outranks the transcript's newer request.
import { beforeEach, describe, expect, it } from "vitest";
import { coldSendInputsFor } from "@/lib/cold-send";
import { lastRequestAt, useLastRequestStore } from "@/stores/lastRequestStore";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import { useResumeCtxStore } from "@/stores/resumeCtxStore";
import { useTabsStore } from "@/stores/tabsStore";
import { turnSignal } from "@/components/stream-view/pane-machine";

const MIN = 60_000;
const NOW = 1_800_000_000_000;
const tab = { tabId: "t1", session: { session_id: "s1" } };

beforeEach(() => {
  useLastRequestStore.setState({ byKey: {} });
  useResumeCtxStore.setState({ byTab: {} });
  usePaneActivityStore.setState({ byTab: {} } as never);
  useTabsStore.setState({ tabs: [{ ...tab, agentId: "alpha", label: "alpha", status: "ready", overrides: {} }] as never });
});

/** A turn the pane's machine sees end at `endAt` (his send a minute before). */
const turnEndsAt = (endAt: number) => {
  turnSignal("t1", { kind: "userInput", now: endAt - MIN });
  turnSignal("t1", { kind: "transcriptRecord", record: "result", now: endAt });
};

describe("E20 / B682 + B683: one clock of the last request", () => {
  it("keeps the newest request of a pane's session, whatever the order it learns them in", () => {
    const { note } = useLastRequestStore.getState();
    note("t1", "s1", NOW - 8 * 60 * MIN); // a resume's seed from hours before (B682)
    note("t1", "s1", NOW - 25 * MIN); // the transcript's newest request
    note("t1", "s1", NOW - 60 * MIN); // an older figure arriving late changes nothing
    expect(lastRequestAt(useLastRequestStore.getState().byKey, "t1", "s1")).toBe(NOW - 25 * MIN);
    expect(lastRequestAt(useLastRequestStore.getState().byKey, "t1", "s2")).toBeNull();
  });

  it("a long turn's recent model call keeps the composer warm though the turn ended 71 min ago (B683)", () => {
    turnEndsAt(NOW - 71 * MIN);
    const before = coldSendInputsFor(tab, "next", NOW);
    expect(before.cache?.kind).toBe("cold");
    useLastRequestStore.getState().note("t1", "s1", NOW - 7 * MIN);
    const after = coldSendInputsFor(tab, "next", NOW);
    expect(after.cache?.kind).toBe("warm");
    expect(after.cache?.lastMs).toBe(NOW - 7 * MIN);
  });

  it("I0043: a turn's end the pane's machine writes is the clock's, read as one value", () => {
    turnEndsAt(NOW - 3 * MIN);
    expect(lastRequestAt(useLastRequestStore.getState().byKey, "t1", "s1")).toBe(NOW - 3 * MIN);
    expect(coldSendInputsFor(tab, "next", NOW).cache?.lastMs).toBe(NOW - 3 * MIN);
  });

  it("I0043: a resumed closed history's end (stamped now by the machine) is not a request", () => {
    turnSignal("t1", { kind: "resumed", lastTurnClosed: true, now: NOW });
    expect(lastRequestAt(useLastRequestStore.getState().byKey, "t1", "s1")).toBeNull();
  });
});

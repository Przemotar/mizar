import { describe, expect, it } from "vitest";
import { focusTargetTab, paneStatus, statusSlots } from "./status-api";
import type { Tab } from "@/stores/tabsStore";
import type { PaneActivity } from "@/stores/paneActivityStore";

const NOW = 1_000_000;

function tab(id: string, extra: Partial<Tab> = {}): Tab {
  return {
    tabId: id,
    agentId: `agent-${id}`,
    label: `label-${id}`,
    session: {
      session_id: `sid-${id}`,
      agent_id: `agent-${id}`,
      working_dir: "/mock",
      spawned_at: "",
    },
    status: "ready",
    overrides: {},
    ...extra,
  } as Tab;
}

const finished: PaneActivity = {
  lastActivityTs: NOW - 60_000,
  lastEndTurnTs: NOW - 60_000,
  lastUserInputTs: NOW - 120_000,
};
const midTurn: PaneActivity = {
  lastActivityTs: NOW - 2_000,
  lastEndTurnTs: NOW - 60_000,
  lastUserInputTs: NOW - 70_000,
};

describe("paneStatus (B138)", () => {
  it("reads every state the attention chip knows", () => {
    expect(paneStatus(tab("a"), undefined, false, NOW)).toBe("idle");
    expect(paneStatus(tab("a"), midTurn, false, NOW)).toBe("working");
    expect(paneStatus(tab("a"), finished, false, NOW)).toBe("waiting");
    expect(
      paneStatus(tab("a"), { ...finished, backgroundRunning: 1 }, false, NOW),
    ).toBe("background");
    expect(paneStatus(tab("a"), finished, true, NOW)).toBe("asking");
    expect(
      paneStatus(tab("a", { status: "spawning" }), undefined, false, NOW),
    ).toBe("starting");
    expect(
      paneStatus(tab("a", { status: "error" }), undefined, false, NOW),
    ).toBe("error");
    expect(
      paneStatus(tab("a", { status: "ended" }), finished, false, NOW),
    ).toBe("ended");
  });

  it("an open question outranks a running turn", () => {
    expect(paneStatus(tab("a"), midTurn, true, NOW)).toBe("asking");
  });
});

describe("statusSlots (B138)", () => {
  it("numbers the grid in order, minimized panes last, terminal tiles skipped", () => {
    const tabs = [
      tab("a"),
      tab("m", { minimized: true }),
      tab("t", { kind: "terminal", terminalFor: "sid-a" }),
      tab("b", { sessionTitle: "refactor api" }),
    ];
    const slots = statusSlots(
      tabs,
      { a: midTurn, b: finished },
      { m: true },
      "b",
      NOW,
    );
    expect(slots.map((s) => [s.slot, s.sessionId, s.state, s.level])).toEqual([
      [1, "sid-a", "working", 1],
      [2, "sid-b", "waiting", 3],
      [3, "sid-m", "asking", 4],
    ]);
    expect(slots[1]).toMatchObject({
      name: "refactor api",
      agent: "agent-b",
      active: true,
      minimized: false,
    });
    expect(slots[2].minimized).toBe(true);
  });
});

describe("focusTargetTab (B138)", () => {
  const tabs = [tab("a"), tab("m", { minimized: true }), tab("b")];
  it("a number is a slot in grid order", () => {
    expect(focusTargetTab(tabs, "1")).toBe("a");
    expect(focusTargetTab(tabs, "2")).toBe("b");
    expect(focusTargetTab(tabs, "3")).toBe("m");
    expect(focusTargetTab(tabs, "4")).toBeNull();
    expect(focusTargetTab(tabs, "0")).toBeNull();
  });
  it("anything else is a session id", () => {
    expect(focusTargetTab(tabs, "sid-m")).toBe("m");
    expect(focusTargetTab(tabs, "nope")).toBeNull();
  });
});

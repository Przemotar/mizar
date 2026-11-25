// s836 point I (owner) — the update button asks before it quits the app out from under live work.
//
// An update replaces the app and restarts it, which kills every PTY it hosts. Done mid-turn that is
// the point-13 harm one level up. The count is positive evidence from two sources the app already
// holds (a pane derived `busy`, and the rows Claude Code's own TUI footer publishes); with nothing
// busy there is NO dialog at all, so the common path keeps its one click.

import { describe, it, expect } from "vitest";
import { countBusy, interruptPrompt } from "../update-busy";
import type { PaneActivity } from "@/stores/paneActivityStore";
import type { Tab } from "@/stores/tabsStore";

const NOW = 1_800_000_000_000;

const tab = (id: string, sessionId: string): Pick<Tab, "tabId" | "status" | "session" | "label"> => ({
  tabId: id,
  label: id,
  status: "ready",
  session: { session_id: sessionId, working_dir: "/tmp", agent_id: "a" } as Tab["session"],
});

/** A turn in progress: the last chunk is AFTER the last end-turn (derivePaneState -> busy). */
const busyActivity: PaneActivity = {
  lastActivityTs: NOW - 200,
  lastEndTurnTs: NOW - 10_000,
  lastUserInputTs: NOW - 20_000,
};
const idleActivity: PaneActivity = {
  lastActivityTs: NOW - 60_000,
  lastEndTurnTs: NOW - 60_000,
  lastUserInputTs: NOW - 60_000,
};

const strip = (rows: number, doneOnly = false) => ({
  rows: Array.from({ length: rows }, () => ({
    type: "general-purpose",
    activity: "working",
    elapsed: "31s",
    focused: false,
  })),
  attachable: true,
  doneOnly,
  backgroundDialog: false,
});

describe("countBusy", () => {
  it("counts panes mid-turn and the subagents their TUIs report", () => {
    const count = countBusy(
      [tab("t1", "s1"), tab("t2", "s2")],
      { t1: busyActivity, t2: idleActivity },
      { s1: strip(2), s2: strip(1) },
      NOW,
    );
    expect(count).toEqual({ sessions: 1, subagents: 3 });
  });

  it("does not count a `N done` footer as running", () => {
    const count = countBusy([tab("t1", "s1")], { t1: idleActivity }, { s1: strip(3, true) }, NOW);
    expect(count).toEqual({ sessions: 0, subagents: 0 });
  });

  it("an idle fleet counts nothing", () => {
    const count = countBusy([tab("t1", "s1")], { t1: idleActivity }, {}, NOW);
    expect(count).toEqual({ sessions: 0, subagents: 0 });
  });
});

describe("interruptPrompt (T1818 supersedes the s836 busyUpdateWarning text)", () => {
  const pane = (label: string, subagents = 0) => ({ tabId: label, label, turn: true, subagents });

  it("BUSY -> names the count, the sessions and the subagents, in English", () => {
    const msg = interruptPrompt("update", [pane("alpha", 2), pane("beta", 1)])!;
    expect(msg).toContain('2 sessions are working ("alpha", "beta")');
    expect(msg).toContain("3 subagents running");
    expect(msg).toContain("interrupts them");
  });

  it("singular reads as singular", () => {
    expect(interruptPrompt("close", [pane("alpha", 1)])).toContain('1 session is working ("alpha"), with 1 subagent running');
  });

  it("IDLE -> no dialog at all (null), so the button stays one click", () => {
    expect(interruptPrompt("update", [])).toBe(null);
  });

  it("more than three names collapse into +N more", () => {
    const msg = interruptPrompt("update", ["a", "b", "c", "d", "e"].map((l) => pane(l)))!;
    expect(msg).toContain('5 sessions are working ("a", "b", "c", +2 more)');
  });
});

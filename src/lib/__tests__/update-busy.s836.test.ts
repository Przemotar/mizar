// s836 point I (owner) — the update button asks before it quits the app out from under live work.
//
// An update replaces the app and restarts it, which kills every PTY it hosts. Done mid-turn that is
// the point-13 harm one level up. The count is positive evidence from two sources the app already
// holds (a pane derived `busy`, and the rows Claude Code's own TUI footer publishes); with nothing
// busy there is NO dialog at all, so the common path keeps its one click.

import { describe, it, expect } from "vitest";
import { interruptPrompt } from "../update-busy";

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

// s841 point 2 — owner observations 18, 18b and his 21:39 screenshot.
//
// THE MEASURED CASE, twice on his machine:
//   * the pane's tray: "1 ACTIVE SUBAGENT · ui-worker Launcher batch 7 worker · 32m 44s ↓63.0k"
//     for a worker whose process had died at 21:25;
//   * Claude Code's OWN agents strip, in the raw terminal of the SAME session, at the same moment:
//     "○ ui-worker  Launcher batch 7 worker (resumed)  17s · ↓ 27.4k tokens" - the new worker.
//   * and (18b) a worker that was genuinely running was MISSING from the tray after the resume.
//
// The old rule was "dispatched, and the rendered window carries no record closing it" - which on a
// resumed transcript is not evidence of life: the record that would have closed it was written by
// a process that no longer exists. These are the rules that replace it.

import { describe, it, expect } from "vitest";
import { stripRowMatchesDispatch, type ActiveSubagent } from "../subagent-list";

const NOW = 1_800_000_000_000;

const dispatch = (over: Partial<ActiveSubagent> = {}): ActiveSubagent => ({
  id: "toolu_1",
  title: "Launcher batch 7 worker",
  subagentType: "ui-worker",
  model: null,
  startedAt: NOW - 32 * 60_000,
  depth: 0,
  background: true,
  ...over,
});



describe("matching a strip row to a dispatch (Claude Code prints no id)", () => {
  it("matches on type plus a truncated description, in either direction", () => {
    const agent = dispatch();
    expect(
      stripRowMatchesDispatch({ type: "ui-worker", activity: "Launcher batch 7 wo" }, agent),
    ).toBe(true);
    expect(
      stripRowMatchesDispatch({ type: "ui-worker", activity: "Launcher batch 7 worker (resumed)" }, agent),
    ).toBe(true);
  });

  it("does not match a different description of the same type", () => {
    expect(
      stripRowMatchesDispatch({ type: "ui-worker", activity: "Site hero fix" }, dispatch()),
    ).toBe(false);
  });

  it("does not match a different type", () => {
    expect(
      stripRowMatchesDispatch({ type: "general-purpose", activity: "Launcher batch 7 worker" }, dispatch()),
    ).toBe(false);
  });
});

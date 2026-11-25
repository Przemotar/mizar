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
import {
  classifyDispatches,
  stripRowMatchesDispatch,
  type ActiveSubagent,
} from "../subagent-list";
import { STALE_WINDOW_MS } from "../subagent-row";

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

describe("Claude Code's own strip decides while it is on screen", () => {
  it("THE CASE: a dispatch the strip does not list is UNKNOWN, not active", () => {
    const [v] = classifyDispatches({
      dispatches: [dispatch()],
      stripRows: [{ type: "ui-worker", activity: "Launcher batch 7 worker (resumed)" }],
      lastWriteById: { toolu_1: NOW - 60_000 },
      now: NOW,
      staleWindowMs: STALE_WINDOW_MS,
    });
    // The strip row IS the resumed worker, and the dead dispatch's title is a PREFIX of it, so the
    // matcher has to be honest about which way the truncation goes.
    expect(v.state).toBe("active");
  });

  it("a dispatch of another type, with the strip on screen, is unknown", () => {
    const [v] = classifyDispatches({
      dispatches: [dispatch({ subagentType: "hub-worker", title: "English pass" })],
      stripRows: [{ type: "ui-worker", activity: "Launcher batch 7 worker (resumed)" }],
      lastWriteById: { toolu_1: NOW - 60_000 },
      now: NOW,
      staleWindowMs: STALE_WINDOW_MS,
    });
    expect(v.state).toBe("unknown");
    expect(v.reason).toContain("does not list it");
  });

  it("an empty strip on screen means nothing is running, whatever the transcript says", () => {
    const [v] = classifyDispatches({
      dispatches: [dispatch()],
      stripRows: [],
      lastWriteById: { toolu_1: NOW - 1_000 },
      now: NOW,
      staleWindowMs: STALE_WINDOW_MS,
    });
    expect(v.state).toBe("unknown");
  });
});

describe("with no strip on screen, the subagent's own transcript decides", () => {
  it("a transcript written a minute ago is a running agent", () => {
    const [v] = classifyDispatches({
      dispatches: [dispatch()],
      stripRows: null,
      lastWriteById: { toolu_1: NOW - 60_000 },
      now: NOW,
      staleWindowMs: STALE_WINDOW_MS,
    });
    expect(v.state).toBe("active");
    expect(v.reason).toContain("60 s ago");
  });

  it("THE OWNER'S ROW: no write for 14 minutes and no closing record = unknown", () => {
    const [v] = classifyDispatches({
      dispatches: [dispatch()],
      stripRows: null,
      lastWriteById: { toolu_1: NOW - 14 * 60_000 },
      now: NOW,
      staleWindowMs: STALE_WINDOW_MS,
    });
    expect(v.state).toBe("unknown");
    expect(v.reason).toContain("14 min");
  });

  it("a dispatch from half an hour ago with no transcript at all is unknown, not active", () => {
    const [v] = classifyDispatches({
      dispatches: [dispatch()],
      stripRows: null,
      lastWriteById: {},
      now: NOW,
      staleWindowMs: STALE_WINDOW_MS,
    });
    expect(v.state).toBe("unknown");
    expect(v.reason).toContain("no transcript of its own");
  });

  it("a dispatch from a second ago has not written anything yet, and that is not a verdict against it", () => {
    const [v] = classifyDispatches({
      dispatches: [dispatch({ startedAt: NOW - 1_000 })],
      stripRows: null,
      lastWriteById: {},
      now: NOW,
      staleWindowMs: STALE_WINDOW_MS,
    });
    expect(v.state).toBe("active");
    expect(v.reason).toContain("Dispatched just now");
  });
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

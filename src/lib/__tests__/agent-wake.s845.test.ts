// T1765 — a worker woken by SendMessage after its report is RUNNING again.
//
// The fixture below is this run's own shape (wake-don't-respawn): dispatch -> the worker files a
// `<task-notification>` -> the orchestrator sends the next card to the SAME agent id. The owner's
// screenshot (s845 11:55) is the launcher showing "5 done" while Claude Code's footer showed that
// worker active with its current tool and 372.2k tokens.
//
// FAILS BEFORE: `wokenAgents` did not exist, and the strip decided "finished" from the notification
// alone - the later SendMessage only refreshed the row's title.

import { describe, it, expect } from "vitest";
import { wokenAgents, wakeStateFor, WAKE_WRITE_TOLERANCE_MS } from "@/lib/agent-wake";
import { activityColumn } from "@/lib/subagent-row";
import type { RenderedMessage } from "@/lib/claude-session";

const T0 = 1_700_000_000_000;

const notification = (agentId: string, at: number): RenderedMessage => ({
  id: `n-${agentId}-${at}`,
  role: "user",
  timestamp: at,
  finalized: true,
  contentBlocks: [
    {
      type: "text",
      text:
        `<task-notification>\n<task-id>${agentId}</task-id>\n` +
        `<tool-use-id>toolu_${agentId}</tool-use-id>\n<status>completed</status>\n` +
        `<summary>Background command "Agent: ui-worker" completed (exit code 0)</summary>\n</task-notification>`,
    },
  ],
});

const sendMessage = (to: string, at: number, message: string): RenderedMessage => ({
  id: `s-${to}-${at}`,
  role: "assistant",
  timestamp: at,
  finalized: true,
  contentBlocks: [
    { type: "tool_use", toolName: "SendMessage", toolUseId: `tu-${to}-${at}`, input: { to, message } },
  ],
});

const CARD = "NEXT CARD - T1760: Debug usage & loading, the usage-audit instrument first.";

describe("a woken worker (T1765)", () => {
  it("THE CASE: a SendMessage after the notification re-activates the agent, with the card as its title", () => {
    const woken = wokenAgents([
      notification("ui-worker", T0),
      sendMessage("ui-worker", T0 + 60_000, CARD),
    ]);
    expect(woken.get("ui-worker")).toEqual({ atMs: T0 + 60_000, title: CARD });
  });

  it("a card sent BEFORE the report is that report's own work - not a wake", () => {
    const woken = wokenAgents([
      sendMessage("ui-worker", T0, CARD),
      notification("ui-worker", T0 + 60_000),
    ]);
    expect(woken.has("ui-worker")).toBe(false);
  });

  it("the NEXT notification puts it back: the wake is gone and the row returns to done exactly once", () => {
    const messages = [
      notification("ui-worker", T0),
      sendMessage("ui-worker", T0 + 60_000, CARD),
      notification("ui-worker", T0 + 600_000),
    ];
    expect(wokenAgents(messages).has("ui-worker")).toBe(false);
    // ...and one more card wakes it again, once.
    const again = wokenAgents([...messages, sendMessage("ui-worker", T0 + 700_000, "NEXT CARD - T1765")]);
    expect(again.size).toBe(1);
    expect(again.get("ui-worker")!.title).toBe("NEXT CARD - T1765");
  });

  it("a message with no text keeps the previous title rather than inventing one", () => {
    const woken = wokenAgents([notification("w", T0), sendMessage("w", T0 + 1_000, "")]);
    expect(woken.get("w")).toEqual({ atMs: T0 + 1_000, title: null });
  });

  it("only agents that were reported are candidates; an unaddressed SendMessage is ignored", () => {
    const woken = wokenAgents([
      {
        id: "x",
        role: "assistant",
        timestamp: T0,
        finalized: true,
        contentBlocks: [{ type: "tool_use", toolName: "SendMessage", toolUseId: "t", input: { message: "hi" } }],
      },
    ]);
    expect(woken.size).toBe(0);
  });
});

describe("which signal says it is running (wakeStateFor)", () => {
  it("the message wins when there is one", () => {
    expect(
      wakeStateFor({ reportedAtMs: T0, wake: { atMs: T0 + 10, title: CARD }, lastActivityMs: T0 }),
    ).toEqual({ source: "message", sinceMs: T0 + 10, title: CARD });
  });

  it("THE RESUME CASE: no message in the window, but its RESTORED report's transcript kept growing", () => {
    const state = wakeStateFor({
      reportedAtMs: T0,
      wake: undefined,
      lastActivityMs: T0 + WAKE_WRITE_TOLERANCE_MS + 1,
      restoredReport: true,
    });
    expect(state).toEqual({ source: "transcript", sinceMs: T0 + WAKE_WRITE_TOLERANCE_MS + 1, title: null });
    expect(activityColumn({ finished: false, wokenBy: "transcript" })).toBe("running (by transcript)");
    expect(activityColumn({ finished: false, lastAction: "Read x.ts", wokenBy: "transcript" })).toBe(
      "Read x.ts · running (by transcript)",
    );
  });

  it("a write in the same moment as the report is NOT a resurrection", () => {
    expect(
      wakeStateFor({ reportedAtMs: T0, wake: undefined, lastActivityMs: T0 + 1_000, restoredReport: true }),
    ).toBeNull();
  });

  it("INSIDE the rendered window the file is NOT a witness: no message, no wake", () => {
    // The waking message would be visible here if it existed; a sidecar mtime newer than the
    // report is an artefact, and drawing a done worker as running is the opposite defect.
    expect(
      wakeStateFor({ reportedAtMs: T0, wake: undefined, lastActivityMs: T0 + 10 * 60_000 }),
    ).toBeNull();
  });

  it("an agent with no report at all is not woken - it was never done", () => {
    expect(
      wakeStateFor({ reportedAtMs: null, wake: undefined, lastActivityMs: T0 + 999_999 }),
    ).toBeNull();
  });
});

// B271 (found by B264 O1): Claude Code's wakeup, cron and task-stop details were not drawn - since
// their classic widgets went, ScheduleWakeup, CronCreate and TaskStop rendered as a bare action row
// (the tool name and its first input string: the wakeup's prompt, the cron expression, a task id).
// The payloads below are VERBATIM from the s836 / s839 tests of the removed widgets (CC 2.1.270 /
// 2.1.272 transcripts), recovered from git history.

import { describe, it, expect } from "vitest";
import { cronSummary, formatDelay, rowTitle, stoppedTaskLine, wakeupSummary, type ToolBlock } from "@/lib/conversation-new";

function block(toolName: string, input: Record<string, unknown>, result?: ToolBlock["result"]): ToolBlock {
  return { type: "tool_use", toolUseId: `tu_${toolName}`, toolName, input, result } as ToolBlock;
}

// ScheduleWakeup: the tool_result block itself is the JSON (8 arming, 4 stopping records measured)
const ARMED = JSON.stringify({ scheduledFor: 1789374420000, clampedDelaySeconds: 60, wasClamped: false });
const STOPPED = JSON.stringify({ scheduledFor: 0, clampedDelaySeconds: 0, wasClamped: false, stopped: true, cancelledWakeups: 2 });
// CronCreate: prose in the block, the facts on toolUseResult (meta)
const CRON_META = { id: "9fbf8ae3", humanSchedule: "Every 30 minutes", recurring: true, durable: false };
const CRON_PROSE =
  "Scheduled recurring job 9fbf8ae3 (Every 30 minutes). Session-only (not written to disk, dies " +
  "when Claude exits). Auto-expires after 7 days. Use CronDelete to cancel sooner.";
// TaskStop: toolUseResult
const STOP_META = {
  message: "Successfully stopped task: a6b8e0d71c35d806d (Build landing page v5 (one version))",
  task_id: "a6b8e0d71c35d806d",
  task_type: "local_agent",
  command: "Build landing page v5 (one version)",
};

describe("B271: ScheduleWakeup says the delay that will really happen", () => {
  it("armed: 'in 1m · reason', the wake time in the tooltip", () => {
    const t = rowTitle(block("ScheduleWakeup", { delaySeconds: 60, reason: "check the worker", prompt: "look again" }, { content: ARMED, isError: false }));
    expect(t.verb).toBe("ScheduleWakeup");
    expect(t.name).toBe("in 1m · check the worker");
    expect(t.full).toMatch(/wakes this session at \d\d:\d\d/);
  });

  it("clamped: the delay from clampedDelaySeconds, and 'clamped from' the one asked for", () => {
    const meta = { scheduledFor: 1, clampedDelaySeconds: 2700, wasClamped: true };
    const t = rowTitle(block("ScheduleWakeup", { delaySeconds: 7200, reason: "away-watch" }, { content: "Wakeup scheduled.", isError: false, meta }));
    expect(t.name).toBe("in 45m (clamped from 2h) · away-watch");
  });

  it("a stop call: 'stopped · 2 cancelled'", () => {
    expect(rowTitle(block("ScheduleWakeup", { stop: true }, { content: STOPPED, isError: false })).name).toBe("stopped · 2 cancelled");
    expect(wakeupSummary({ stop: true }, null)).toBe("stopped");
  });

  it("no result yet: the asked delay, never an invented time", () => {
    expect(rowTitle(block("ScheduleWakeup", { delaySeconds: 300, reason: "later" })).name).toBe("in 5m · later");
    expect(wakeupSummary({ reason: "later" }, null)).toBe("later");
    expect(wakeupSummary({}, null)).toBe("scheduled");
  });

  it("delays read the way the operator reads them", () => {
    expect([45, 720, 2700, 4500, 7200].map(formatDelay)).toEqual(["45s", "12m", "45m", "1h 15m", "2h"]);
  });
});

describe("B271: CronCreate says when the job runs, in Claude Code's words", () => {
  it("'scheduled: Every 30 minutes · recurring', the cron expression in the tooltip", () => {
    const t = rowTitle(block("CronCreate", { cron: "*/30 * * * *", prompt: "Orchestrator heartbeat" }, { content: CRON_PROSE, isError: false, meta: CRON_META }));
    expect(t.verb).toBe("CronCreate");
    expect(t.name).toBe("scheduled: Every 30 minutes · recurring");
    expect(t.full).toContain("cron */30 * * * *");
  });

  it("a one-shot job says so", () => {
    expect(cronSummary({ cron: "0 9 * * *" }, { humanSchedule: "At 09:00", recurring: false })).toBe("scheduled: At 09:00 · once");
  });

  it("without humanSchedule: the expression that was asked for", () => {
    expect(rowTitle(block("CronCreate", { cron: "*/30 * * * *", prompt: "beat" })).name).toBe("scheduled: */30 * * * *");
    expect(cronSummary({}, null)).toBe("scheduled");
  });
});

describe("B271: TaskStop names the worker it stopped", () => {
  it("'stopped local_agent · <command>', the task id in the tooltip", () => {
    const t = rowTitle(block("TaskStop", { task_id: "a6b8e0d71c35d806d" }, { content: STOP_META.message, isError: false, meta: STOP_META }));
    expect(t.verb).toBe("TaskStop");
    expect(t.name).toBe("stopped local_agent · Build landing page v5 (one version)");
    expect(t.full).toContain("task a6b8e0d71c35d806d");
  });

  it("a result naming neither keeps the plain row (the id), nothing invented", () => {
    expect(stoppedTaskLine(null)).toBeNull();
    expect(stoppedTaskLine({ message: "ok" })).toBeNull();
    expect(rowTitle(block("TaskStop", { task_id: "abc" }, { content: "ok", isError: false })).name).toBe("abc");
  });

  it("a failed stop does not claim it stopped anything", () => {
    const t = rowTitle(block("TaskStop", { task_id: "abc" }, { content: "No task found", isError: true, meta: STOP_META }));
    expect(t.name).not.toMatch(/^stopped/);
  });
});

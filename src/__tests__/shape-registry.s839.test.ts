// s839 - CC 2.1.272 added `CronCreate`, the `task_id`/`task_type`/`command` trio on a `TaskStop`
// result, and an `auto-continuation` origin; the drift gate listed them as shapes the launcher
// renders nowhere. B264 (O1, 2026-10-21): the CronCreate / TaskStop / ScheduleWakeup widgets that
// drew those fields could not be reached (a full gate run with a probe on ToolWidget) and are gone,
// so their fields were KNOWN_DROPPED; the auto-continuation strip stays. B271 (owner go, 2026-10-22):
// the action row draws those fields now (lib/conversation-new scheduleTitle), so they are RENDERED again.

import { describe, it, expect } from "vitest";
import { classifyUserTurn } from "@/lib/user-turn-origin";
import { RENDERED as RENDERED_SHAPES, KNOWN_DROPPED as DROPPED_SHAPES } from "../../scripts/transcript-shapes.mjs";

// The registries are keyed by shape name, and a lookup here may name a shape that is absent.
const RENDERED: Record<string, string | undefined> = RENDERED_SHAPES;
const KNOWN_DROPPED: Record<string, string | undefined> = DROPPED_SHAPES;

describe("an auto-continuation is the session resuming ITSELF (s839)", () => {
  it("wins over the isMeta flag the same record carries", () => {
    const r = classifyUserTurn({
      type: "user",
      isMeta: true,
      origin: { kind: "auto-continuation" },
      message: {
        role: "user",
        content:
          "Your claude.ai usage limit has reset. Continue the task you were working on when the " +
          "limit was reached; do not repeat work that is already complete.",
      },
    });
    expect(r.kind).toBe("auto-continued");
    expect(r.label).toBe("auto-continued");
  });

  it("an ordinary injected row is untouched", () => {
    expect(classifyUserTurn({ type: "user", isMeta: true }).label).toBe("injected context");
  });
});

describe("the shape registry makes the claim checkable", () => {
  it("the auto-continuation origin is RENDERED", () => {
    expect(RENDERED["origin:auto-continuation"]).toBeTruthy();
    expect(KNOWN_DROPPED["origin:auto-continuation"]).toBeUndefined();
  });

  it("B271: the wakeup, cron and task-stop fields are RENDERED by the action row", () => {
    for (const shape of [
      "toolUseResult.humanSchedule",
      "toolUseResult.recurring",
      "toolUseResult.task_id",
      "toolUseResult.task_type",
      "toolUseResult.command",
      "toolUseResult.scheduledFor",
      "toolUseResult.clampedDelaySeconds",
      "toolUseResult.wasClamped",
      "toolUseResult.stopped",
      "toolUseResult.cancelledWakeups",
    ]) {
      expect(RENDERED[shape], shape).toMatch(/NewActionRow \(B271/);
      expect(KNOWN_DROPPED[shape], shape).toBeUndefined();
    }
    for (const tool of ["tool:ScheduleWakeup", "tool:CronCreate", "tool:TaskStop"]) {
      expect(RENDERED[tool], tool).toMatch(/B271/);
    }
  });

  it("B264: no tool claims a widget that no longer exists", () => {
    for (const [shape, where] of Object.entries(RENDERED)) {
      expect(String(where), shape).not.toMatch(
        /\b(Bash|FileRead|FileWrite|FileEdit|Grep|Glob|WebFetch|WebSearch|TodoWrite|Task|NotebookEdit|ScheduleWakeup|CronCreate)ToolUI\b/,
      );
    }
  });

  it("the two deliberate drops carry a reason", () => {
    for (const shape of ["toolUseResult.id", "toolUseResult.durable"]) {
      expect(KNOWN_DROPPED[shape], shape).toBeTruthy();
      expect(RENDERED[shape], shape).toBeUndefined();
    }
  });

  it("a shape is never in both lists", () => {
    for (const shape of Object.keys(RENDERED)) {
      expect(KNOWN_DROPPED[shape], shape).toBeUndefined();
    }
  });
});

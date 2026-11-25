// @vitest-environment jsdom
//
// T1843 visual audit M9 (s850): the New conversation style was half done.
//   1. the subagent report was still the framed Classic card (green COMPLETED, amber link, native ▼);
//   2. the per-group context marker was an amber "+437" chip (taste log s849: no gold labels);
//   3. the group header read "0.0 s" for an 18 s turn - it measured first call to last result and
//      left out the seconds the model spent writing the calls.
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NewSubagentReportRow } from "@/components/conversation/NewConversation";
import { groupDurationMs, GROUP_DURATION_FLOOR_MS } from "@/lib/conversation-new";
import type { ObservabilityEvent } from "@/lib/tauri";
import type { TaskNotification } from "@/lib/task-notification";

afterEach(cleanup);

const REPORT: TaskNotification = {
  taskId: "a123",
  toolUseId: "toolu_task",
  status: "completed",
  summary: "done",
  result: "The function is `apply_discount(price, percent)`.",
  note: null,
  outputFile: null,
  usage: { tokens: 25_600, toolUses: 1, durationMs: 4_000 },
};

describe("T1843 M9 - the subagent report is one row", () => {
  it("renders as a quiet action row, not the framed card with a status chip", () => {
    const open = vi.fn();
    render(
      <NewSubagentReportRow
        notifications={[REPORT]}
        dispatch={{ description: "Extract function signatures from pricing.py", subagentType: "general-purpose", model: "claude-haiku-4-5" }}
        onOpenWorker={open}
      />,
    );
    const row = screen.getByTestId("nc-subagent-report");
    expect(row.className).toContain("lc-nc-item");
    expect(screen.queryByTestId("task-notification-card")).toBeNull();
    // Visual audit M11: the viewer's word for the state (Claude Code wrote `completed`).
    expect(row.textContent).toContain("Subagent finished");
    expect(row.textContent).toContain("Extract function signatures from pricing.py");
    expect(row.textContent).not.toContain("COMPLETED");
    expect(screen.getByTestId("nc-row-stat").textContent).toContain("1 tool use");
    // Collapsed by default; one click opens the report and the worker link.
    expect(row.textContent).not.toContain("apply_discount");
    fireEvent.click(row.querySelector("button")!);
    expect(row.textContent).toContain("apply_discount");
    fireEvent.click(screen.getByText("Open worker transcript"));
    expect(open).toHaveBeenCalledWith("a123");
  });

  it("a notification is routed to the row (the Classic card went 2026-10-05)", () => {
    const src = readFileSync(join(__dirname, "..", "claude", "messages", "MessageDispatch.tsx"), "utf8");
    expect(src).toMatch(/return \(\s*<NewSubagentReportRow/);
    expect(src).not.toContain("TaskNotificationCard");
  });
});

const S = "s";
const tool = (id: string, turn: number, ts: number): ObservabilityEvent =>
  ({ kind: "tool", session_id: S, tool_use_id: id, tool_name: "Read", summary: "", turn, timestamp: ts }) as ObservabilityEvent;
const result = (id: string, turn: number, ts: number): ObservabilityEvent =>
  ({ kind: "tool_result", session_id: S, tool_use_id: id, bytes: 10, is_error: false, turn, timestamp: ts }) as ObservabilityEvent;
const injected = (turn: number, ts: number): ObservabilityEvent =>
  ({ kind: "injected", session_id: S, record_uuid: "r", label: "system-reminder", bytes: 10, turn, timestamp: ts }) as ObservabilityEvent;

describe("T1843 M9 - the group duration is the work, not only the calls", () => {
  it("starts at the previous thing in the same turn, so the model's writing time counts", () => {
    // Prompt context at t=0, the model writes for 17.9 s, two fast calls land at once.
    const ev = [injected(2, 0), tool("a", 2, 17_900), tool("b", 2, 17_900), result("a", 2, 17_950), result("b", 2, 18_000)];
    expect(groupDurationMs(ev, ["a", "b"])).toBe(18_000);
  });

  it("ignores earlier turns and falls back to the first call when nothing earlier was recorded", () => {
    const ev = [injected(1, 0), tool("a", 2, 5_000), result("a", 2, 5_400)];
    expect(groupDurationMs(ev, ["a"])).toBe(400);
  });

  it("a span under the floor is unknown, never '0.0 s'", () => {
    const ev = [tool("a", 2, 1_000), result("a", 2, 1_000)];
    expect(GROUP_DURATION_FLOOR_MS).toBe(50);
    expect(groupDurationMs(ev, ["a"])).toBeNull();
  });
});

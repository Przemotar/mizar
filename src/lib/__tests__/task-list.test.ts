// s811: the native task list derived from TaskCreate/TaskUpdate tool calls.
import { describe, it, expect } from "vitest";
import { deriveTaskList } from "../task-list";
import type { RenderedMessage } from "@/lib/claude-session";

function msgWithTools(
  blocks: Array<{ name: string; input: Record<string, unknown>; result?: string; isError?: boolean }>,
): RenderedMessage {
  return {
    id: `m-${Math.random().toString(36).slice(2, 8)}`,
    role: "assistant",
    timestamp: 1000,
    finalized: true,
    contentBlocks: blocks.map((b, i) => ({
      type: "tool_use" as const,
      toolUseId: `tu-${i}-${b.name}`,
      toolName: b.name,
      input: b.input,
      ...(b.result !== undefined
        ? { result: { content: b.result, isError: b.isError ?? false } }
        : {}),
    })),
  };
}

describe("deriveTaskList", () => {
  it("creates tasks with ids parsed from the TaskCreate result", () => {
    const out = deriveTaskList([
      msgWithTools([
        { name: "TaskCreate", input: { subject: "Do A", activeForm: "Doing A" }, result: "Task #1 created successfully: Do A" },
        { name: "TaskCreate", input: { subject: "Do B" }, result: "Task #2 created successfully: Do B" },
      ]),
    ]);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ id: "1", subject: "Do A", status: "pending" });
  });

  it("applies TaskUpdate status transitions by id", () => {
    const out = deriveTaskList([
      msgWithTools([
        { name: "TaskCreate", input: { subject: "A", activeForm: "Doing A" }, result: "Task #1 created successfully: A" },
      ]),
      msgWithTools([{ name: "TaskUpdate", input: { taskId: 1, status: "in_progress" }, result: "Updated task #1 status" }]),
      msgWithTools([{ name: "TaskUpdate", input: { taskId: 1, status: "completed" }, result: "Updated task #1 status" }]),
    ]);
    expect(out[0]!.status).toBe("completed");
  });

  it("ignores a FAILED TaskUpdate (the result is the truth)", () => {
    const out = deriveTaskList([
      msgWithTools([
        { name: "TaskCreate", input: { subject: "A" }, result: "Task #1 created successfully: A" },
      ]),
      msgWithTools([{ name: "TaskUpdate", input: { taskId: 1, status: "completed" }, result: "no such task", isError: true }]),
    ]);
    expect(out[0]!.status).toBe("pending");
  });

  it("returns empty for a conversation without task tools", () => {
    expect(deriveTaskList([msgWithTools([{ name: "Bash", input: { command: "ls" } }])])).toEqual([]);
  });
});

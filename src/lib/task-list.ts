// s811 (user-caught): Claude Code's NATIVE task list (TaskCreate / TaskUpdate — the "Todo"
// checkboxes the TUI draws under its spinner) was invisible in the rich view. The data was
// already flowing: every TaskCreate/TaskUpdate is an ordinary tool_use in the transcript, and
// the created id comes back in the tool_result ("Task #N created successfully: …"). This
// derives the CURRENT list state from those calls — deterministic, replay-safe, no buffer
// scraping (the s797 lesson: correlate off reliable signals, not TUI strings).

import type { RenderedMessage } from "@/lib/claude-session";

export type DerivedTaskStatus = "pending" | "in_progress" | "completed";

export interface DerivedTask {
  /** Task id parsed from the TaskCreate result ("Task #7 created…"); null until known. */
  id: string | null;
  subject: string;
  status: DerivedTaskStatus;
  /** Present-continuous label shown while in_progress (TaskCreate's activeForm). */
  activeForm?: string;
}

function resultText(content: string | unknown[] | undefined): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((c) => {
        const t = (c as { text?: unknown })?.text;
        return typeof t === "string" ? t : "";
      })
      .join("");
  }
  return "";
}

/** Does this message make or change a task? */
export const hasTaskCall = (m: RenderedMessage): boolean => m.contentBlocks.some((b) => b.type === "tool_use" && (b.toolName === "TaskCreate" || b.toolName === "TaskUpdate"));

/** Walk the conversation and reconstruct the native task list's current state. */
export function deriveTaskList(messages: RenderedMessage[]): DerivedTask[] {
  const tasks: DerivedTask[] = [];
  const byId = new Map<string, DerivedTask>();
  for (const m of messages) {
    for (const b of m.contentBlocks) {
      if (b.type !== "tool_use") continue;
      if (b.toolName === "TaskCreate") {
        const input = (b.input ?? {}) as Record<string, unknown>;
        const t: DerivedTask = {
          id: null,
          subject: typeof input.subject === "string" && input.subject ? input.subject : "(task)",
          status: "pending",
          activeForm: typeof input.activeForm === "string" ? input.activeForm : undefined,
        };
        const rc = b.result && !b.result.isError ? resultText(b.result.content) : "";
        const idMatch = rc.match(/Task #(\d+)/);
        if (idMatch) {
          t.id = idMatch[1]!;
          byId.set(t.id, t);
        }
        tasks.push(t);
      } else if (b.toolName === "TaskUpdate") {
        const input = (b.input ?? {}) as Record<string, unknown>;
        // A failed update did not change anything — skip it (the result is the truth).
        if (b.result?.isError) continue;
        const id = input.taskId !== undefined && input.taskId !== null ? String(input.taskId) : "";
        const t = byId.get(id);
        if (!t) continue;
        const status = input.status;
        if (status === "pending" || status === "in_progress" || status === "completed") {
          t.status = status;
        } else if (status === "deleted") {
          byId.delete(id);
          const idx = tasks.indexOf(t);
          if (idx >= 0) tasks.splice(idx, 1);
        }
        if (typeof input.subject === "string" && input.subject) t.subject = input.subject;
      }
    }
  }
  return tasks;
}

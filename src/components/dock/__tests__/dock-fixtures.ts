// What the bottom panel's tests feed it: helper files, what a helper's transcript says, and the messages that start and
// end helpers and background commands.
import { screen } from "@testing-library/react";
import type { RenderedBlock, RenderedMessage } from "@/lib/claude-session";
import type { SubagentEntry } from "@/lib/subagent-view";
import type { SubagentUsage } from "@/lib/tauri";

export const NOW = Date.parse("2026-12-28T12:00:00.000Z");
export const MIN = 60_000;
export const HOUR = 60 * MIN;

/** A helper's file: writing two seconds ago, unless `over` says otherwise. */
export const helperFile = (id: string, over: Partial<SubagentEntry> = {}): SubagentEntry => ({
  agent_id: id,
  tool_use_id: `toolu_${id}`,
  agent_type: "general-purpose",
  description: `task of ${id}`,
  model: "opus",
  spawn_depth: 1,
  last_activity_ms: NOW - 2_000,
  first_activity_ms: NOW - 754_000,
  has_transcript: true,
  last_line: "Bash",
  stopped_by_user: false,
  working_dir: "/mock/alpha",
  ...over,
});

export const helperUsage = (over: Partial<SubagentUsage> = {}): SubagentUsage => ({
  child_session_id: "c",
  input_tokens: 1,
  output_tokens: 1,
  cache_read_tokens: 0,
  cache_creation_tokens: 0,
  context_tokens: 248_800,
  model: "claude-opus-5-5",
  effort: "medium",
  last_activity_ms: NOW - 2_000,
  agent_type: "general-purpose",
  spawn_depth: 1,
  child_count: 0,
  last_action: "Edit parser.ts",
  tool_calls: 3,
  ...over,
});

let n = 0;
const message = (role: "user" | "assistant", at: number, block: RenderedBlock): RenderedMessage => ({ id: `m${++n}`, role, timestamp: at, finalized: true, contentBlocks: [block] });
export const text = (words: string, at = NOW) => message("assistant", at, { type: "text", text: words });
export const toolCall = (toolName: string, input: Record<string, unknown>, result?: string, at = NOW, toolUseId = `toolu_call${n + 1}`, meta?: Record<string, unknown>) =>
  message("assistant", at, { type: "tool_use", toolUseId, toolName, input, ...(result === undefined ? {} : { result: { content: result, isError: false, ...(meta ? { meta } : {}) } }) } as RenderedBlock);

/** A helper started in the background: the call has its answer, the helper has not reported. */
export const dispatch = (id: string, at = NOW - 5 * MIN, input: Record<string, unknown> = {}) =>
  toolCall("Agent", { description: `task of ${id}`, subagent_type: "general-purpose", run_in_background: true, ...input }, "Async agent launched successfully.", at, `toolu_${id}`);

/** Claude Code's notice that a helper or a command ended. */
export const ended = (id: string, status = "completed", at = NOW - MIN, summary = `Agent "${id}" finished`) =>
  message("user", at, { type: "text", text: `<task-notification>\n<task-id>${id}</task-id>\n<tool-use-id>toolu_${id}</tool-use-id>\n<status>${status}</status>\n<summary>${summary}</summary>\n</task-notification>` });

/** A command left running in the background; it prints to /tmp/tasks/<id>.output. */
export const shell = (id: string, at = NOW, input: Record<string, unknown> = {}) =>
  toolCall("Bash", { command: `run ${id}`, description: `Start ${id}`, run_in_background: true, ...input }, `Command running in background with ID: ${id}. Output is being written to: /tmp/tasks/${id}.output. You will be notified when it completes.`, at);

export const sum = () => screen.getByTestId("dock-sum").textContent;
export const helpers = () => screen.queryAllByTestId("dock-helper");
/** A helper's row by its name. */
export const helperRow = (name: string) => {
  const li = helpers().find((r) => r.querySelector(".name")!.textContent === name);
  if (!li) throw new Error(`no helper "${name}" among: ${helpers().map((r) => r.querySelector(".name")!.textContent).join(", ") || "none"}`);
  return { li, dot: li.dataset.dot, doing: li.querySelector(".doing")!.textContent, time: li.querySelector(".time")!.textContent, hint: li.querySelector<HTMLButtonElement>(".row")!.title, button: li.querySelector<HTMLButtonElement>(".row")! };
};

// B618: what one line of Mizar's own mod means for a pane (pure): the main agent's turn ending, with
// Claude Code's reason, and the permission prompt's call until it is settled. use-mod-events.ts
// applies them to the pane.
import type { TurnEndReason } from "@/lib/session-machine";
import type { ModPermission } from "@/components/conversation/pending-approval";
import type { ModLine } from "@/lib/tauri";

const REASONS: readonly TurnEndReason[] = ["answer", "aborted", "refusal", "error"];

/** The pane's next pending permission after one line of its session (pure). */
export function nextModPermission(current: ModPermission | null, line: ModLine): ModPermission | null {
  if (line.ev === "permission" && typeof line.tool === "string") return { tool: line.tool, input: line.input, useId: line.useId, at: line.t };
  if (line.ev === "tool.done" && current && line.tool === current.tool) return null;
  if (line.ev === "turn.complete" && !line.agent) return null;
  return current;
}

/** The turn end a line means for the main agent's turn, or null (a subagent's, or another line). */
export function modTurnEnd(line: ModLine): TurnEndReason | null {
  if (line.ev !== "turn.complete" || line.agent) return null;
  return REASONS.includes(line.reason as TurnEndReason) ? (line.reason as TurnEndReason) : null;
}


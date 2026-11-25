// B581: how each background dispatch of this pane ended, by its `<task-notification>` (keyed by the
// dispatching call's `tool_use` id), so a backgrounded subagent's row stops reading "in background"
// once Claude Code reports it ended. Empty = no pane context (the rows keep the launch-ack tag).

import { createContext, useMemo } from "react";
import type { RenderedMessage } from "@/lib/claude-session";
import { backgroundDispatchOutcomes, type AgentOutcome } from "@/lib/subagent-list";

export type BackgroundOutcomes = ReadonlyMap<string, AgentOutcome | null>;

export const BackgroundOutcomesContext = createContext<BackgroundOutcomes>(new Map());

/** The pane's outcomes, with a NEW map only when an outcome changes: every row reads this context,
 *  and a map rebuilt on each streamed message would re-render all of them (B289). */
export function useBackgroundOutcomes(messages: readonly RenderedMessage[]): BackgroundOutcomes {
  const key = useMemo(() => JSON.stringify([...backgroundDispatchOutcomes(messages)]), [messages]);
  return useMemo(() => new Map(JSON.parse(key) as Array<[string, AgentOutcome | null]>), [key]);
}

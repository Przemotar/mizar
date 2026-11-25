// T1748 (s832) — the pane's session id, for widgets deep in the tree.
//
// The Agent row needs it to open the worker's transcript (the viewer is keyed by PARENT session +
// agent id), and it sits under Messages -> unit -> ActionGroup -> ToolActionRow -> ToolWidget. A
// context is 10 lines; threading a prop through five components that do not care about it is the
// kind of change that makes the next one harder. Mirrors the existing
// `ToolOutputExpandedContext` pattern in the same directory.

import { createContext, useContext } from "react";
import type { KnownAgent } from "@/lib/agent-directory";

export const PaneSessionContext = createContext<string | undefined>(undefined);

/** The session this transcript belongs to, or undefined outside a pane (tests, export). */
export function usePaneSessionId(): string | undefined {
  return useContext(PaneSessionContext);
}

// s835 — who the ids in a SendMessage call refer to. Built from the transcript the pane is already
// rendering (the Agent dispatch that minted each id), provided alongside the session id for the
// same reason: the consumer is five components deep and nothing between them cares.
export const AgentDirectoryContext = createContext<Map<string, KnownAgent> | undefined>(undefined);

/** Every agent this transcript dispatched, keyed by id — or undefined outside a pane. */
export function useAgentDirectory(): Map<string, KnownAgent> | undefined {
  return useContext(AgentDirectoryContext);
}

// s836 point H — the session's working directory, for the same reason as the two above: the `git
// diff` behind a Bash-written file is asked for five components down, and nothing in between cares.
export const SessionCwdContext = createContext<string | undefined>(undefined);

/** The directory this session runs in, or undefined outside a pane. */
export function useSessionCwd(): string | undefined {
  return useContext(SessionCwdContext);
}

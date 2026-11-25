// s835 — who is `to: "ad7fac47be7b63f62"`?
//
// A `SendMessage` call addresses a worker by the opaque id Claude Code minted when it was
// dispatched, and that id means nothing on its own. But the SAME transcript holds the dispatch
// that produced it: the Agent tool_use carries `subagent_type` / `description` in its input, and
// its result meta carries the `agentId`. Pairing the two turns the id into a name the operator
// recognises — and when the pairing is not there, the row shows the id, never a guess.
//
// Measured on this session's jsonl (CC 2.1.270): 4 Agent dispatches, each with a result whose meta
// names `agentId`; 9 SendMessage calls, every `to` matching one of those four ids.

import type { RenderedMessage } from "@/lib/claude-session";
import { agentDispatchResult } from "@/lib/tool-result-extras";

export interface KnownAgent {
  agentId: string;
  /** `subagent_type` from the dispatch — "general-purpose", "claude-code-guide"… */
  agentType: string | null;
  /** the dispatch's `description` — its human title. */
  description: string | null;
  /** the dispatch's `model`, when it named one. `null` = inherited. */
  model: string | null;
}

const AGENT_TOOL_NAMES = new Set(["Agent", "Task"]);

/** Every agent this transcript dispatched, keyed by the id later messages address it with. */
export function buildAgentDirectory(messages: RenderedMessage[]): Map<string, KnownAgent> {
  const dir = new Map<string, KnownAgent>();
  for (const m of messages) {
    for (const b of m.contentBlocks) {
      if (b.type !== "tool_use" || !AGENT_TOOL_NAMES.has(b.toolName)) continue;
      const dispatch = agentDispatchResult(b.result?.meta);
      if (!dispatch?.agentId) continue;
      const input = (b.input ?? {}) as Record<string, unknown>;
      const str = (k: string): string | null => {
        const v = input[k];
        return typeof v === "string" && v.trim() ? v.trim() : null;
      };
      dir.set(dispatch.agentId, {
        agentId: dispatch.agentId,
        agentType: str("subagent_type"),
        description: str("description"),
        model: str("model"),
      });
    }
  }
  return dir;
}

/**
 * How a recipient should READ. Never invents: an id the transcript does not explain comes back as
 * the id itself, marked unknown, so the row is honest about what it could resolve.
 */
export function describeRecipient(
  id: string,
  dir: Map<string, KnownAgent> | undefined,
): { label: string; detail: string; known: boolean } {
  const known = dir?.get(id);
  if (!known) {
    return {
      label: id,
      detail: `Agent id ${id}. This transcript holds no dispatch naming it, so nothing more is claimed about it.`,
      known: false,
    };
  }
  const label = known.description ?? known.agentType ?? id;
  const parts = [`Agent id ${id}`];
  if (known.agentType) parts.push(`type ${known.agentType}`);
  if (known.model) parts.push(`model ${known.model}`);
  if (known.description) parts.push(`dispatched as "${known.description}"`);
  return { label, detail: parts.join(" · "), known: true };
}

/**
 * s836 point R (owner, 22:05) - how a worker is NAMED on a message or spawn card: the tray's own
 * shape, `<kind> \u00b7 <task description>`, never the raw `a834...` id.
 *
 * An id this transcript holds no dispatch for cannot be named at all - the card then says
 * "unknown agent" and puts the id in the tooltip, because printing an id the operator cannot read
 * is the thing this replaced.
 */
export function recipientHeading(
  id: string,
  dir: Map<string, KnownAgent> | undefined,
): { label: string; detail: string; known: boolean } {
  const known = dir?.get(id);
  if (!known) {
    return {
      label: "unknown agent",
      detail: `Agent id ${id}. This transcript holds no dispatch naming it, so nothing more is claimed about it.`,
      known: false,
    };
  }
  const kind = known.agentType ?? "agent";
  const label = known.description ? `${kind} \u00b7 ${known.description}` : kind;
  return { label, detail: describeRecipient(id, dir).detail, known: true };
}

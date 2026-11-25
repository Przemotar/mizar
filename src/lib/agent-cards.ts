// L12 point 2 (owner, s844 20:35, third oddity) — a strip row titles itself with the LATEST CARD.
//
// "The strip's row titles stay the SPAWN description ('Card I8 rules radar') while the worker
// already runs its next card by message (wake-don't-respawn is the run's default shape) — the row
// should show the latest card sent, i.e. the last SendMessage's first line to that id."
//
// MEASURED on this run's own transcript (CC 2.1.273): 3 `Agent` dispatches, each with a result whose
// `toolUseResult.agentId` names the worker, and 10 `SendMessage` calls whose `to` is one of those
// ids and whose `message` opens with the card line ("NEXT CARD - E18 (same worktree/branch/commit
// contract: scope …"). So the title is a fact in the transcript, not an inference.
//
// The dispatch description stays the title until the first card arrives — that is what the row
// should say while the worker is still on its spawn brief.

import type { RenderedMessage } from "@/lib/claude-session";

/** The `to`-addressed tools that carry a card. `SendMessage` is the one Claude Code ships. */
const SEND_TOOL_NAMES = new Set(["SendMessage"]);

/** First non-empty line, bounded — a row title, not a paragraph. */
export function cardFirstLine(text: string, max = 120): string | null {
  const line = text.split("\n").find((l) => l.trim().length > 0);
  if (!line) return null;
  const trimmed = line.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed;
}

/**
 * The latest card sent to each agent id, in transcript order (later wins).
 *
 * An agent addressed with an empty message keeps whatever it had: a card with no text is not a
 * newer title, it is a missing one.
 */
export function latestCardsByAgent(messages: RenderedMessage[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of messages) {
    for (const b of m.contentBlocks) {
      if (b.type !== "tool_use" || !SEND_TOOL_NAMES.has(b.toolName)) continue;
      const input = (b.input ?? {}) as Record<string, unknown>;
      const to = typeof input.to === "string" ? input.to.trim() : "";
      if (!to) continue;
      const raw =
        typeof input.message === "string"
          ? input.message
          : typeof input.prompt === "string"
            ? input.prompt
            : "";
      const line = raw ? cardFirstLine(raw) : null;
      if (line) out.set(to, line);
    }
  }
  return out;
}

/**
 * The title a strip row should carry: the latest card if there is one, otherwise the spawn
 * description it was dispatched with.
 *
 * `restoredCard` is the same fact read from the WHOLE transcript by the resume-state scan — after a
 * `--resume` the cards sent before the boundary are outside the rendered window entirely.
 */
export function rowTitle(
  spawnDescription: string,
  latestCard: string | null | undefined,
  restoredCard?: string | null,
): { title: string; fromCard: boolean } {
  const card = (latestCard ?? "").trim() || (restoredCard ?? "").trim();
  if (card) return { title: card, fromCard: true };
  return { title: spawnDescription, fromCard: false };
}

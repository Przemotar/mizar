// One block of an assistant message: prose (final or intermediate), thinking, a tool.
// B83: split out of `Messages.tsx`.

import type { RenderedBlock } from "@/lib/claude-session";
import { AssistantTextMessage } from "./AssistantTextMessage";
import { AssistantThinkingMessage } from "./AssistantThinkingMessage";
import { ToolWidget } from "../ToolWidget";
import { isInlineTool } from "@/lib/inline-tools";
import { NewActionRow } from "@/components/conversation/NewConversation";
import { SystemTextMessage } from "./SystemTextMessage";

export function AssistantBlock({
  block,
  isFirst,
  verbose,
  isTranscriptMode,
  isBackground = false,
  timestamp,
  apiError = false,
}: {
  block: RenderedBlock;
  isFirst: boolean;
  verbose: boolean;
  isTranscriptMode: boolean;
  /** T630 #Q3 s269 — background pane: de-noise (collapse intermediate prose + compact Skill chips). */
  isBackground?: boolean;
  /** T604 #11 — owning message timestamp (ms) → on-hover "X min temu". */
  timestamp?: number;
  /** B622: the message is a request Claude Code gave up on - its words are the error line. */
  apiError?: boolean;
}) {
  if (block.type === "text") {
    const inner = (
      <AssistantTextMessage
        text={block.text}
        addMargin={isFirst}
        shouldShowDot={isFirst}
        verbose={verbose}
        timestamp={timestamp}
        apiError={apiError}
      />
    );
    // T1876 item 2a: prose is plain text behind a thin rule, never a card. B168: intermediate prose
    // is always shown in full (the collapsed one-liner went with the Display panel).
    return (
      <div className="lc-nc-msg" data-testid="nc-prose">
        {inner}
      </div>
    );
  }
  if (block.type === "thinking") {
    return (
      <AssistantThinkingMessage
        thinking={block.thinking}
        durationMs={block.durationMs ?? null}
        addMargin={isFirst}
        verbose={verbose}
        isTranscriptMode={isTranscriptMode}
        plain
      />
    );
  }
  if (block.type === "tool_use") {
    // Skill invocations stay prominent (on top) in the FOCUSED pane — full
    // SkillToolUI chip. In a BACKGROUND pane (Q3 s269) they render as the compact
    // expandable row too, to de-noise the multi-pane view (click still expands).
    // s837 point 18 (found by the new render-audit fixtures): the INLINE tools — the question and
    // the answer, the message to a worker, a skill, a tool search — were routed here like any
    // other tool, so each card still wore a generic "🔧 Used" row above it. That row is exactly
    // what points 1 and 15 removed from the action group; it survived at this seam, and the gate
    // could not see it because no fixture drew these tools at all.
    // L15 point 8a (owner s845 09:38): the ANSWERED question is the decision the turn was made of,
    // so it renders expanded in a background pane too - never folded into a compact tool row. A
    // background pane is where he actually reads them: four panes, at most one of them focused.
    if (isInlineTool(block.toolName) && (!isBackground || block.toolName === "AskUserQuestion" || block.toolName === "ExitPlanMode")) {
      return <ToolWidget block={block} />;
    }
    // Other standalone tools: the same quiet row a group step is.
    return <NewActionRow block={block} />;
  }
  // B516: a server tool's step (the advisor asked, its answer that only Claude reads) is one muted
  // row, as Claude Code draws it, not prose.
  if (block.type === "system") return <SystemTextMessage text={block.text} title={block.title} hooks={block.hooks} />;
  return null;
}

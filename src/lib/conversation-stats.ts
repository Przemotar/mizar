// Session 234 (non-stop): pure conversation statistics over the RenderedMessage[]
// model — message/role counts, per-tool histogram, thinking blocks, duration.
// Used for the "Session summary" header in the Markdown export and as a
// hover tooltip on the export bar. Fully unit-testable (no DOM / Tauri).

import type { RenderedMessage } from "@/lib/claude-session";

export interface ConversationStats {
  messageCount: number;
  byRole: { user: number; assistant: number; system: number };
  /** toolName → invocation count. */
  toolUsage: Record<string, number>;
  totalToolCalls: number;
  thinkingBlocks: number;
  /** last − first message timestamp (ms), or null if <2 messages. */
  durationMs: number | null;
}

export function computeConversationStats(messages: RenderedMessage[]): ConversationStats {
  const byRole = { user: 0, assistant: 0, system: 0 };
  const toolUsage: Record<string, number> = {};
  let totalToolCalls = 0;
  let thinkingBlocks = 0;
  let minTs = Number.POSITIVE_INFINITY;
  let maxTs = Number.NEGATIVE_INFINITY;

  for (const m of messages) {
    byRole[m.role] += 1;
    if (Number.isFinite(m.timestamp)) {
      if (m.timestamp < minTs) minTs = m.timestamp;
      if (m.timestamp > maxTs) maxTs = m.timestamp;
    }
    for (const b of m.contentBlocks) {
      if (b.type === "tool_use") {
        toolUsage[b.toolName] = (toolUsage[b.toolName] ?? 0) + 1;
        totalToolCalls += 1;
      } else if (b.type === "thinking") {
        thinkingBlocks += 1;
      }
    }
  }

  const durationMs = messages.length >= 2 && Number.isFinite(minTs) && Number.isFinite(maxTs)
    ? Math.max(0, maxTs - minTs)
    : null;

  return { messageCount: messages.length, byRole, toolUsage, totalToolCalls, thinkingBlocks, durationMs };
}

/** Human-friendly duration ("3 min", "1 h 12 min", "45 s"). */
export function formatDuration(ms: number): string {
  const totalSec = Math.round(ms / 1000);
  if (totalSec < 60) return `${totalSec} s`;
  const totalMin = Math.round(totalSec / 60);
  if (totalMin < 60) return `${totalMin} min`;
  const h = Math.floor(totalMin / 60);
  const min = totalMin % 60;
  return min > 0 ? `${h} h ${min} min` : `${h} h`;
}

export interface StatsMarkdownOptions {
  includeTools?: boolean;
  includeThinking?: boolean;
}

/** A "## Session summary" Markdown block. Respects tool/thinking inclusion. */
export function statsToMarkdown(stats: ConversationStats, options: StatsMarkdownOptions = {}): string {
  const includeTools = options.includeTools ?? true;
  const includeThinking = options.includeThinking ?? true;
  const lines: string[] = ["## Session summary", ""];
  lines.push(`- Messages: ${stats.messageCount} (🧑 ${stats.byRole.user} · 🤖 ${stats.byRole.assistant}${stats.byRole.system ? ` · ⚙️ ${stats.byRole.system}` : ""})`);
  if (stats.durationMs !== null) lines.push(`- Duration: ${formatDuration(stats.durationMs)}`);
  if (includeThinking && stats.thinkingBlocks > 0) lines.push(`- Thinking blocks: ${stats.thinkingBlocks}`);
  if (includeTools && stats.totalToolCalls > 0) {
    const breakdown = Object.entries(stats.toolUsage)
      .sort((a, b) => b[1] - a[1])
      .map(([name, n]) => `${name}×${n}`)
      .join(", ");
    lines.push(`- Tool calls: ${stats.totalToolCalls} (${breakdown})`);
  }
  return lines.join("\n");
}

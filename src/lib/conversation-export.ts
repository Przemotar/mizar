// Export a rendered conversation to readable Markdown: a pure transform over `RenderedMessage[]`
// (no DOM / Tauri), used by StreamView's "Export to Markdown" action.

import type { RenderedBlock, RenderedMessage } from "@/lib/claude-session";
import { computeConversationStats, statsToMarkdown } from "@/lib/conversation-stats";

export interface ConversationExportMeta {
  /** Agent label (e.g. "alpha"). */
  agentLabel?: string;
  /** Model name from the session init event. */
  model?: string;
  /** Session UUID (claude --resume id). */
  sessionUuid?: string;
  /** Export time (Unix ms). Defaults to Date.now() at call site for the filename. */
  exportedAt?: number;
}

export interface ConversationExportOptions {
  /** Include assistant thinking blocks (as muted blockquotes). Default true. */
  includeThinking?: boolean;
  /** Include tool invocations + their results. Default true. */
  includeTools?: boolean;
  /** Include tool result bodies (inside collapsible blocks). Default true. */
  includeToolResults?: boolean;
  /** Prepend a "Session summary" stats block. Default true. */
  includeStats?: boolean;
}

const ROLE_HEADING: Record<RenderedMessage["role"], string> = {
  user: "🧑 User",
  assistant: "🤖 Assistant",
  system: "⚙️ System",
};

/** Pick the most salient one-line summary from a tool's input object. */
export function summarizeToolInput(toolName: string, input: Record<string, unknown>): string {
  const str = (key: string): string | undefined => {
    const v = input[key];
    return typeof v === "string" ? v : undefined;
  };
  let summary: string | undefined;
  switch (toolName) {
    case "Edit":
    case "Write":
    case "Read":
    case "NotebookEdit":
      summary = str("file_path");
      break;
    case "Bash":
      summary = str("command") ?? str("description");
      break;
    case "Grep":
    case "Glob":
      summary = str("pattern");
      break;
    case "WebFetch":
      summary = str("url");
      break;
    case "WebSearch":
      summary = str("query");
      break;
    case "Task":
    case "Agent":
      summary = str("description") ?? str("subagent_type");
      break;
    case "Skill":
      summary = str("skill");
      break;
    case "TodoWrite":
      summary = "todos updated";
      break;
    default:
      summary = undefined;
  }
  if (summary === undefined) {
    // Generic fallback: first short string value.
    for (const v of Object.values(input)) {
      if (typeof v === "string" && v.length <= 200) {
        summary = v;
        break;
      }
    }
  }
  return (summary ?? "").replace(/[\r\n]+/g, " ").trim();
}

/** Coerce a tool result content (string | unknown[]) to a flat string. */
function resultToString(content: string | unknown[]): string {
  if (typeof content === "string") return content;
  // Array of content blocks (e.g. [{type:"text",text:"…"}]) → join text parts.
  return content
    .map((part) => {
      if (typeof part === "string") return part;
      if (part && typeof part === "object" && "text" in part) {
        const t = (part as { text?: unknown }).text;
        return typeof t === "string" ? t : "";
      }
      return "";
    })
    .join("\n")
    .trim();
}

/**
 * Wrap `body` in a fenced code block whose fence is longer than any backtick run
 * inside it — so result bodies that themselves contain ``` do not break the doc.
 */
export function fencedCodeBlock(body: string, lang = ""): string {
  let maxRun = 0;
  let run = 0;
  for (const ch of body) {
    if (ch === "`") {
      run += 1;
      if (run > maxRun) maxRun = run;
    } else {
      run = 0;
    }
  }
  const fence = "`".repeat(Math.max(3, maxRun + 1));
  return `${fence}${lang}\n${body}\n${fence}`;
}

function formatTime(ms: number): string {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString();
}

function renderBlock(block: RenderedBlock, opts: Required<ConversationExportOptions>): string | null {
  switch (block.type) {
    case "text": {
      const text = block.text.trim();
      return text.length > 0 ? text : null;
    }
    case "thinking": {
      if (!opts.includeThinking) return null;
      const thinking = block.thinking.trim();
      if (!thinking) return null;
      const quoted = thinking
        .split("\n")
        .map((l) => `> ${l}`)
        .join("\n");
      return `> 💭 *Thinking:*\n${quoted}`;
    }
    case "system": {
      const text = block.text.trim();
      return text.length > 0 ? `_${text}_` : null;
    }
    case "tool_use": {
      if (!opts.includeTools) return null;
      const summary = summarizeToolInput(block.toolName, block.input);
      const head = summary ? `**🔧 ${block.toolName}** — \`${summary}\`` : `**🔧 ${block.toolName}**`;
      if (!opts.includeToolResults || !block.result) return head;
      const body = resultToString(block.result.content);
      if (!body) return head;
      const label = block.result.isError ? "result (error)" : "result";
      return `${head}\n<details><summary>${label}</summary>\n\n${fencedCodeBlock(body)}\n\n</details>`;
    }
    default:
      return null;
  }
}

/** Convert a rendered conversation to a Markdown document. */
export function conversationToMarkdown(
  messages: RenderedMessage[],
  meta: ConversationExportMeta = {},
  options: ConversationExportOptions = {},
): string {
  const opts: Required<ConversationExportOptions> = {
    includeThinking: options.includeThinking ?? true,
    includeTools: options.includeTools ?? true,
    includeToolResults: options.includeToolResults ?? true,
    includeStats: options.includeStats ?? true,
  };

  const lines: string[] = [];
  lines.push(`# Claude Code conversation${meta.agentLabel ? ` — ${meta.agentLabel}` : ""}`);
  lines.push("");

  const metaBits: string[] = [];
  if (meta.model) metaBits.push(`Model: \`${meta.model}\``);
  if (meta.sessionUuid) metaBits.push(`Session: \`${meta.sessionUuid}\``);
  metaBits.push(`Messages: ${messages.length}`);
  metaBits.push(`Exported: ${formatTime(meta.exportedAt ?? Date.now())}`);
  lines.push(`> ${metaBits.join(" · ")}`);
  lines.push("");

  if (opts.includeStats && messages.length > 0) {
    const stats = computeConversationStats(messages);
    lines.push(statsToMarkdown(stats, { includeTools: opts.includeTools, includeThinking: opts.includeThinking }));
    lines.push("");
  }

  for (const msg of messages) {
    const rendered = msg.contentBlocks
      .map((b) => renderBlock(b, opts))
      .filter((s): s is string => s !== null);
    if (rendered.length === 0) continue;

    lines.push("---");
    lines.push("");
    const time = formatTime(msg.timestamp);
    lines.push(`## ${ROLE_HEADING[msg.role]}${time ? ` · ${time}` : ""}`);
    lines.push("");
    lines.push(rendered.join("\n\n"));
    lines.push("");
  }

  return lines.join("\n").trimEnd() + "\n";
}

/** Filename for a downloaded conversation export. */
export function conversationExportFilename(meta: ConversationExportMeta = {}): string {
  const stamp = new Date(meta.exportedAt ?? Date.now())
    .toISOString()
    .slice(0, 19)
    .replace(/[:.]/g, "-");
  const agent = (meta.agentLabel ?? "claude").replace(/[^A-Za-z0-9-]+/g, "-");
  return `conversation-${agent}-${stamp}.md`;
}

// T569 #15 session 226: collapse tool output to a summary line by default, plus an expand toggle.
// User prefers a one-liner over an auto-shown snippet (Read / Bash / Write / Generic ...).
// Shared so every tool widget collapses consistently. Tiny outputs (≤3 lines) stay inline.

import { openFilePreview } from "@/lib/file-preview-origin";
import { useContext, useState, type ReactNode } from "react";
import { ExpandCaret } from "@/components/ui/icons";
import { ToolOutputExpandedContext } from "./tool-output-context";
import { parsePersistedOutput } from "@/lib/persisted-output";
import { formatTokensCompact } from "@/lib/statusline-bridge";

const INLINE_THRESHOLD = 3;

/** English plural for "line": 1 line / N lines. */
function pluralLinii(n: number): string {
  return n === 1 ? "line" : "lines";
}

// s811 (user ask): the toggle names the LINE count but not the SIZE — and size is what the
// operator wants when judging what a tool result costs the model's context. UTF-8 bytes
// (Polish text is multi-byte; .length would undercount). The "~tok" is an estimate
// (~3.5 bytes/token, mixed Polish/English/code) — tilde says so.
function formatKb(content: string): string {
  const bytes = new TextEncoder().encode(content).length;
  const tok = Math.round(bytes / 3.5);
  const tokLabel = `~${formatTokensCompact(tok)} tok`;
  if (bytes < 1024) return `${bytes} B · ${tokLabel}`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} kB · ${tokLabel}`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB · ${tokLabel}`;
}

interface Props {
  /** Always-visible summary line (e.g. "Read 40 lines (4.0 KB)"). */
  summary?: ReactNode;
  /** Full output; rendered in a <pre> only when expanded (or when ≤ INLINE_THRESHOLD). */
  content: string;
  /** Override the line count used for the toggle label (defaults to content lines). */
  lineCount?: number;
  /** Wrap long lines (command/output) instead of horizontal scroll. */
  /** Color for the <pre> text. */
  color?: string;
}

export function CollapsibleOutput({ summary, content, lineCount, color }: Props) {
  // s797 — an output too large to send arrives as a NOTE naming the file that holds it. Rendering
  // the note verbatim (what happened until now) hands the operator a wall of text whose one useful
  // line is a path he then has to select and open elsewhere. Every tool widget funnels through
  // here, so reading it once fixes it for all of them.
  //
  // Computed here but branched on BELOW the hooks: an early return above them would change this
  // component's hook count the moment a pane's content flips between shapes.
  const persisted = parsePersistedOutput(content);
  const body = persisted ? persisted.preview : content;
  const lines = lineCount ?? (body ? body.split("\n").length : 0);
  const collapsible = lines > INLINE_THRESHOLD;
  // T604: when shown via an expanded ToolActionRow, start expanded (no redundant
  // second toggle). Standalone usage keeps collapse-by-default (context = false).
  const startExpanded = useContext(ToolOutputExpandedContext);
  const [expanded, setExpanded] = useState(startExpanded);
  const show = !collapsible || expanded;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      {summary}
      {persisted && (
        <div style={{ fontSize: 12, color: "var(--fg-secondary)", display: "flex", flexWrap: "wrap", gap: 6 }}>
          <span>
            Output too large{persisted.size ? ` (${persisted.size})` : ""} — full text in the file
            {persisted.preview ? ", preview below" : ""}:
          </span>
          <button
            type="button"
            title={persisted.path}
            onClick={(e) => openFilePreview(persisted.path, e.currentTarget)}
            style={{
              fontFamily: "var(--font-mono)",
              fontSize: 12,
              color: "var(--fg-primary)",
              background: "transparent",
              border: "none",
              borderBottom: "1px dotted var(--fg-muted)",
              cursor: "pointer",
              padding: 0,
              textAlign: "left",
              wordBreak: "break-all",
            }}
          >
            {persisted.path.split(/[\\/]/).pop() || persisted.path}
          </button>
        </div>
      )}
      {show && body.trim() !== "" && (
        <pre
          style={{
            margin: 0,
            fontFamily: "var(--font-mono)",
            fontSize: 12,
            color: color ?? "var(--fg-secondary)",
            background: "var(--bg-elevated)",
            padding: "6px 10px",
            borderRadius: 4,
            // s837 point 30 (owner's law, 11:06): a session element never needs horizontal
            // scrolling. Output used to default to `white-space: pre` + `overflow: auto`, so a long
            // command line or a wide log ran off the right edge of the pane with a scrollbar under
            // it. There is no longer a non-wrapping mode to opt into.
            whiteSpace: "pre-wrap",
            wordBreak: "break-word",
            overflowWrap: "anywhere",
            overflowX: "hidden",
            overflowY: "auto",
            maxHeight: "70vh",
          }}
        >
          {body}
        </pre>
      )}
      {collapsible && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          style={{
            alignSelf: "flex-start",
            fontSize: 12,
            color: "var(--fg-secondary)",
            background: "transparent",
            border: "none",
            cursor: "pointer",
            padding: 0,
            opacity: 0.85,
          }}
        >
          <ExpandCaret expanded={expanded} /> {expanded ? "Collapse" : `Show ${lines} ${pluralLinii(lines)} · ${formatKb(body)}`}
        </button>
      )}
    </div>
  );
}

// s839 obs 3 — what a local slash command's ANSWER looks like in the rich view.
//
// One quiet status row, the way "Set effort level to high (saved as your default…)" wants to be
// read: a fact about the session, not a message from anyone. The bubble it replaces wore a
// "COMMAND EXPANSION" badge and printed the raw `<local-command-stdout>` XML (owner screenshot).
//
// A long answer (`/context`, `/cost`) is still a terminal dump, so it keeps a monospace block
// rather than being squeezed onto one line — but it never wears the operator's voice either.

import { parseSettingChange } from "@/lib/slash-token";
import { ChevronRight } from "lucide-react";
import { hasCellGlyphs, withCellGlyphs } from "@/lib/cell-glyphs";

const MONO = "var(--font-mono)";

/** Above this, the answer is an output dump, not a status line. */
const STATUS_ROW_MAX_CHARS = 200;

export function LocalCommandRowBlock({ text, addMargin }: { text: string; addMargin?: boolean }) {
  const trimmed = text.trim();
  // An empty answer has nothing to say, and the bar already reflects the change.
  if (!trimmed) return null;

  // s845 L14 point 1 (owner, 08:48): a model/effort change is ONE fact, so it renders as one
  // "model -> Opus 5" line; Claude Code's full sentence (which also says the GLOBAL default moved)
  // stays on hover rather than in the stream.
  const change = parseSettingChange(trimmed);
  const oneLine = !trimmed.includes("\n") && trimmed.length <= STATUS_ROW_MAX_CHARS;

  if (change || oneLine) {
    return (
      <div
        className="lc-local-command-row"
        data-testid="local-command-row"
        title={change ? trimmed : undefined}
        style={{
          marginTop: addMargin ? 12 : 4,
          display: "flex",
          gap: 6,
          alignItems: "baseline",
          fontSize: 12,
          color: "var(--fg-muted)",
        }}
      >
        <ChevronRight size={12} aria-hidden style={{ flexShrink: 0 }} />
        <span style={{ wordBreak: "break-word" }}>
          {change ? `${change.kind} → ${change.value}` : trimmed}
        </span>
      </div>
    );
  }

  return (
    <div
      className="lc-local-command-output"
      data-testid="local-command-output"
      style={{
        marginTop: addMargin ? 12 : 4,
        borderLeft: "3px solid var(--border)",
        paddingLeft: 10,
        fontFamily: MONO,
        fontSize: "var(--msg-font-size, 13px)",
        color: "var(--fg-secondary)",
      }}
    >
      <pre style={{ margin: 0, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
        {hasCellGlyphs(trimmed) ? withCellGlyphs(trimmed) : trimmed}
      </pre>
    </div>
  );
}

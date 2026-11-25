// s825-fix2 C6 — how `!` bash-mode rows render: a command line and its output, never a bubble.
//
// The blue bubble is the claim "the operator typed this" (s797). `<bash-input>echo …</bash-input>`
// is Claude Code's own record of the command it ran, and `<bash-stdout>…` is its output — putting
// either in his voice would be the same false-record defect, on top of showing him raw XML.

import { useState } from "react";
import type { BashModeRow } from "@/lib/bash-mode";

/** Output longer than this collapses to a one-line summary with a reveal control. */
const COLLAPSE_LINES = 12;

const MONO = "var(--font-mono)";

export function BashModeBlock({ row, addMargin }: { row: BashModeRow; addMargin?: boolean }) {
  const [expanded, setExpanded] = useState(false);

  if (row.kind === "input") {
    return (
      <div
        className="lc-bash-input"
        style={{
          marginTop: addMargin ? 12 : 0,
          display: "flex",
          gap: 8,
          alignItems: "baseline",
          fontFamily: MONO,
          fontSize: "var(--msg-font-size, 13px)",
          color: "var(--fg-primary)",
          borderLeft: "3px solid var(--border-strong)",
          paddingLeft: 10,
        }}
      >
        <span style={{ color: "var(--fg-muted)" }} aria-hidden>
          $
        </span>
        <span style={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{row.command}</span>
      </div>
    );
  }

  const body = [row.stdout, row.stderr].filter((s) => s.trim()).join("\n");
  if (!body.trim()) {
    return (
      <div
        className="lc-bash-output"
        style={{ fontSize: 11, color: "var(--fg-muted)", paddingLeft: 13, fontFamily: MONO }}
      >
        (no output)
      </div>
    );
  }
  const lines = body.split("\n");
  const collapsible = lines.length > COLLAPSE_LINES;
  const shown = collapsible && !expanded ? lines.slice(0, COLLAPSE_LINES).join("\n") : body;

  return (
    <div
      className="lc-bash-output"
      style={{
        marginTop: 4,
        borderLeft: "3px solid var(--border)",
        paddingLeft: 10,
        fontFamily: MONO,
        fontSize: "var(--msg-font-size, 13px)",
        color: row.stderr.trim() && !row.stdout.trim() ? "var(--fg-secondary)" : "var(--fg-primary)",
      }}
    >
      <pre style={{ margin: 0, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{shown}</pre>
      {collapsible && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          style={{
            background: "transparent",
            border: "none",
            padding: "2px 0 0",
            fontSize: 11,
            color: "var(--fg-muted)",
            cursor: "pointer",
            textDecoration: "underline",
          }}
        >
          {expanded ? "Collapse" : `Show all (${lines.length} lines)`}
        </button>
      )}
    </div>
  );
}

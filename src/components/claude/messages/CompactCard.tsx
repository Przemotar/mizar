// s839 obs 15b — the block Claude Code prints when `/compact` finishes, as one card.
//
// The terminal's version ends with `(ctrl+o to see full summary)`, a keystroke that means nothing
// in a pane. The summary itself is in the transcript (`lib/compact-card.ts` reads it), so the card
// offers it instead of repeating a hint the operator cannot act on.

import { useState } from "react";
import type { CompactCardData } from "@/lib/compact-card";

export function CompactCard({ data }: { data: CompactCardData }) {
  const [open, setOpen] = useState(false);
  const { label, trigger, preTokens, postTokens, files, summary } = data;
  const tokens =
    preTokens !== null && postTokens !== null
      ? `${formatTokens(preTokens)} → ${formatTokens(postTokens)} tokens`
      : null;

  return (
    <div
      data-testid="compact-card"
      style={{
        margin: "8px 0",
        border: "1px solid var(--border)",
        borderRadius: 6,
        background: "color-mix(in oklch, var(--fg-muted) 6%, transparent)",
        padding: "8px 10px",
        fontSize: 12.5,
        color: "var(--fg-secondary)",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <span style={{ color: "var(--fg-muted)" }}>✻</span>
        <span style={{ fontWeight: 500 }}>{label}</span>
        {trigger && <span style={{ opacity: 0.7 }}>· {triggerLabel(trigger)}</span>}
        {tokens && (
          <span style={{ opacity: 0.7, fontVariantNumeric: "tabular-nums" }}>· {tokens}</span>
        )}
        {summary && (
          <button
            type="button"
            data-testid="compact-show-summary"
            onClick={() => setOpen((v) => !v)}
            style={{
              marginLeft: "auto",
              background: "transparent",
              border: "1px solid var(--border)",
              borderRadius: 4,
              color: "var(--fg-secondary)",
              fontSize: 11.5,
              padding: "2px 8px",
              cursor: "pointer",
            }}
          >
            {open ? "Hide summary" : "Show summary"}
          </button>
        )}
      </div>

      {trigger === "idle" && (
        <div data-testid="compact-idle-note" style={{ marginTop: 4, color: "var(--fg-muted)" }}>
          Compacted before the prompt cache expired, so your next message does not resend the whole
          conversation. To go back to it in full, type{" "}
          <code style={{ fontFamily: "var(--font-mono)", fontSize: 11.5, color: "var(--fg-secondary)" }}>/rewind</code>{" "}
          and pick a message from before this point (a fork; that resend then costs the full price).
        </div>
      )}

      {files.length > 0 && (
        <ul style={{ listStyle: "none", margin: "6px 0 0", padding: 0 }}>
          {files.map((f, i) => (
            <li
              key={`${f.path}-${i}`}
              data-testid="compact-file-row"
              style={{
                display: "flex",
                gap: 8,
                fontFamily: "var(--font-mono)",
                fontSize: 11.5,
                color: "var(--fg-muted)",
                padding: "1px 0",
              }}
            >
              <span style={{ opacity: 0.6 }}>{f.kind === "referenced" ? "Referenced file" : "Read"}</span>
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {f.path}
              </span>
              {/* build.md rule 12: a missing count is not zero — the row simply says nothing. */}
              {f.lines !== null && (
                <span style={{ opacity: 0.6, fontVariantNumeric: "tabular-nums" }}>
                  ({f.lines} lines)
                </span>
              )}
            </li>
          ))}
        </ul>
      )}

      {open && summary && (
        <pre
          data-testid="compact-summary"
          style={{
            marginTop: 8,
            marginBottom: 0,
            fontSize: 11.5,
            lineHeight: 1.45,
            fontFamily: "var(--font-mono)",
            whiteSpace: "pre-wrap",
            color: "var(--fg-secondary)",
            maxHeight: 320,
            overflowY: "auto",
          }}
        >
          {summary}
        </pre>
      )}
    </div>
  );
}

/**
 * B181: Claude Code's own trigger word, said for a reader. 2.1.299 compacts a 200K+ conversation
 * left idle ~54 min, just before its one-hour prompt cache expires (`trigger: "idle"`).
 */
export function triggerLabel(trigger: string): string {
  if (trigger === "idle") return "while idle";
  if (trigger === "auto") return "automatic";
  return trigger;
}

function formatTokens(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}

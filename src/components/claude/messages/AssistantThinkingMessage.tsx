// T328 Phase 3: a 1:1 port of claude-code/components/messages/AssistantThinkingMessage.tsx
// Iter 11 fix (Bug U + S): the user was explicit - "the Claude app does not really show
// thinking, but we could". Plus the "Ctrl+O to expand" hint (which collided with the
// view-mode toggle) is replaced by an explicit toggle button. Default = collapsed behind a
// readable button, click = animated expand with the full markdown.
//
// The `verbose` prop (legacy) is ignored — the toggle always works per-instance.

import { ChevronRight } from "lucide-react";
import { useState } from "react";
import { Markdown } from "../Markdown";
import { thoughtLabel, useThinkingDisplay } from "@/lib/thinking-display";
import { PRODUCT } from "@/lib/product";

interface Props {
  thinking: string;
  addMargin?: boolean;
  isTranscriptMode?: boolean;
  verbose?: boolean;
  hideInTranscript?: boolean;
  /** s835: how long the turn spent thinking, when the caller knows. null = no number is claimed. */
  durationMs?: number | null;
  /** T1876 follow-up (owner s852 13:36, mock v8): thinking as a plain "› THINKING preview"
   *  line - no dashed rule, no tint. */
  plain?: boolean;
}

export function AssistantThinkingMessage({
  thinking,
  addMargin = false,
  isTranscriptMode = false,
  verbose = false,
  hideInTranscript = false,
  durationMs = null,
  plain = false,
}: Props) {
  // s837 point 13 (owner) — Claude Code shows "Thinking for 13s…" plus the WHOLE paragraph; the
  // launcher showed one truncated line. What is fixed here is the CONTENT side of that: an expanded
  // block is the full text from the transcript (never a slice), and the header carries the duration
  // when one was measured.
  //
  // The FOLD default deliberately stays where s836 point 5 put it — the launcher folds, a click
  // wins. The card's other sentence ("the setting decides the default expansion") would undo that
  // owner decision, which he made from a screenshot of the harm it caused (every block in every
  // pane expanded, ~1000 px for six lines). Two rulings in opposite directions: the newer one is
  // implemented where it is unambiguous (content), and the fold is left for him to settle.
  useThinkingDisplay(); // read for the label's provenance; it does not decide the fold
  const [override, setOverride] = useState<boolean | null>(null);
  const expanded = override ?? (isTranscriptMode || verbose);
  if (hideInTranscript) return null;
  // s835: for Claude 5, thinking blocks come back with EMPTY text unless the request asked for
  // summaries — so an empty block is a real, common state, not a bug. It gets the fold line with
  // no body: "Thought for N s" (the number only when the caller knows it), never a blank expander.
  if (!thinking.trim()) {
    return (
      <div
        data-testid="thinking-empty"
        data-plain={plain ? "true" : undefined}
        style={{
          marginTop: addMargin ? 12 : 0,
          width: "100%",
          ...(plain
            ? { padding: "1px 0" }
            : { borderLeft: "2px dashed var(--thinking-rule)", borderRadius: "0 6px 6px 0", padding: "3px 10px" }),
          fontSize: 12,
          color: "var(--fg-thinking)",
        }}
        title={`The model returned this thinking block without its text (it sends text only when thinking summaries are requested). Nothing was omitted by ${PRODUCT}.`}
      >
        {thoughtLabel(durationMs)}
      </div>
    );
  }
  // L15 point 8c' (owner ruling s845 09:44) - the L13 "short summary renders inline" rule is
  // removed: EVERY thinking block folds, as it did before L13. One line, the label, and as much of
  // the thinking text as fits on it; a click expands.

  // T569 #21 session 226: collapsed view = 🧠 + a preview of the thinking text (no "Thinking"
  // label); a click expands to the full thinking.
  const firstLine = (thinking.split("\n").find((l) => l.trim()) ?? "").trim();
  const preview = firstLine.length > 140 ? firstLine.slice(0, 140) + "…" : firstLine;

  // T569 #7 session 226: thinking block visually distinct from intermediate prose —
  // dashed indigo left border + faint tint + a "💭 Thinking" label. Unmistakably a
  // thinking block (≠ amber final answer, ≠ plain-border intermediate prose).
  return (
    <div
      data-testid="thinking-block"
      data-plain={plain ? "true" : undefined}
      style={{
        marginTop: addMargin ? 12 : 0,
        width: "100%",
        ...(plain
          ? { padding: "1px 0" }
          : {
              borderLeft: "2px dashed var(--thinking-rule)",
              background: "var(--thinking-wash)",
              borderRadius: "0 6px 6px 0",
              padding: "3px 10px",
            }),
      }}
    >
      {/* T1367 (s668, user-ratified): emoji dropped app-wide; the block's anchor is a small-caps
          "THINKING" label ONCE over the block (scan anchor without per-line noise). Indigo hue
          kept from s226 so thinking stays unmistakable vs prose. App language = English. */}
      <button
        type="button"
        onClick={() => setOverride(!expanded)}
        title={expanded ? "Collapse the thinking" : "Expand the thinking"}
        data-testid="thinking-toggle"
        style={{
          display: "flex",
          alignItems: "center",
          gap: 6,
          width: "100%",
          textAlign: "left",
          background: "transparent",
          border: "none",
          padding: 0,
          cursor: "pointer",
          fontSize: 13,
          color: "var(--fg-thinking)",
          minWidth: 0,
        }}
      >
        <span style={{ display: "inline-block", flexShrink: 0, transform: expanded ? "rotate(90deg)" : "rotate(0)", transition: "transform var(--motion-fast) var(--ease-out)", lineHeight: 0 }}>
          <ChevronRight size={12} aria-hidden />
        </span>
        <span
          style={{
            flexShrink: 0,
            fontSize: 11,
            fontWeight: 590,
            letterSpacing: "0.09em",
          }}
        >
          {/* s835: these blocks ARE summaries (the API omits full thinking for Claude 5), so the
              label states that regardless of the setting; s836 point 5 only took the FOLD away
              from `showThinkingSummaries`. */}
          THINKING
        </span>
        {/* s837 point 13: the duration, when a caller measured one. No number is invented for a
            block whose timing nothing recorded. */}
        {typeof durationMs === "number" && durationMs > 0 && (
          <span
            data-testid="thinking-duration"
            style={{ flexShrink: 0, fontSize: 11, fontVariantNumeric: "tabular-nums" }}
          >
            {thoughtLabel(durationMs)}
          </span>
        )}
        {!expanded && (
          <span
            style={{
              flex: 1,
              minWidth: 0,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              fontStyle: "italic",
              fontWeight: 400,
              color: "var(--fg-muted)",
            }}
          >
            {preview || "thinking…"}
          </span>
        )}
      </button>
      {/* s836 point 5 (owner screenshot 16:19): an expanded block drew ~700 px of EMPTY space under
          six lines of text - roughly a 1000 px block for ~300 px of content. The body used the
          shared animated `lc-collapse` (a grid whose row animates 0fr -> 1fr) inside a
          react-virtuoso item: the row height is measured while that animation runs, and 1fr
          resolves against whatever the grid container is stretched to, so the settled height had
          nothing to do with the text. The body is now plain conditional content - its height IS
          its content, with nothing to mis-measure and no animation to measure during. */}
      {expanded && (
        <div
          data-testid="thinking-body"
          style={{ paddingLeft: 16, paddingTop: 6, fontStyle: "italic" }}
        >
          <Markdown dimColor>{thinking}</Markdown>
        </div>
      )}
    </div>
  );
}

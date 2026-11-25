// T328 Phase 5: 1:1 port z claude-code/components/FallbackToolUseErrorMessage.tsx
// Iter 11 (Bug S): an explicit toggle button instead of the "Ctrl+O to expand" hint.
// Error display for a tool result, wrapped in MessageResponse.

import { useState } from "react";
import { ExpandCaret } from "@/components/ui/icons";
import { MessageResponse } from "../MessageResponse";

const MAX_RENDERED_LINES = 10;

interface Props {
  result: string | unknown[] | undefined;
  verbose?: boolean;
}

function extractTag(content: string, tag: string): string | undefined {
  const re = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`);
  const m = content.match(re);
  return m ? m[1] : undefined;
}

export function FallbackToolUseErrorMessage({ result, verbose }: Props) {
  let error: string;
  if (typeof result !== "string") {
    error = "Tool execution failed";
  } else {
    const extracted = extractTag(result, "tool_use_error") ?? result;
    const trimmed = extracted.replace(/<\/?error>/g, "").trim();
    if (!verbose && trimmed.includes("InputValidationError: ")) {
      error = "Invalid tool parameters";
    } else if (trimmed.startsWith("Error: ") || trimmed.startsWith("Cancelled: ")) {
      error = trimmed;
    } else {
      error = `Error: ${trimmed}`;
    }
  }

  const lines = error.split("\n");
  const plusLines = lines.length - MAX_RENDERED_LINES;
  const [expanded, setExpanded] = useState<boolean>(!!verbose);
  const displayed = expanded ? error : lines.slice(0, MAX_RENDERED_LINES).join("\n");

  return (
    <MessageResponse>
      <div style={{ display: "flex", flexDirection: "column", color: "var(--lc-error)" }}>
        <pre style={{ margin: 0, fontFamily: "var(--font-mono)", whiteSpace: "pre-wrap", fontSize: 13 }}>
          {displayed}
        </pre>
        {plusLines > 0 && (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            style={{
              alignSelf: "flex-start",
              fontSize: 12,
              color: "var(--lc-error)",
              background: "transparent",
              border: "none",
              cursor: "pointer",
              padding: "2px 0",
              opacity: 0.85,
            }}
          >
            <ExpandCaret expanded={expanded} />{" "}
            {expanded
              ? "Collapse"
              : `Show +${plusLines} ${plusLines === 1 ? "line" : "lines"}`}
          </button>
        )}
      </div>
    </MessageResponse>
  );
}

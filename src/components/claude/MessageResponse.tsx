// T328 Phase 3: 1:1 port z claude-code/components/MessageResponse.tsx
// Wraps tool result / response content z `⎿` indicator + dimmed gutter.
// Used by every tool result widget for a consistent visual hierarchy.

import { createContext, useContext, type ReactNode } from "react";
import { TOOL_RESULT_ARROW } from "@/lib/claude-figures";

interface Props {
  children: ReactNode;
  /** Optional fixed height (the claude TUI uses height={1} for single-line errors). */
  height?: number;
}

const MessageResponseContext = createContext(false);

export function MessageResponse({ children, height }: Props) {
  const isInsideResponse = useContext(MessageResponseContext);
  // Avoid a nested ⎿ — when the parent already renders a response wrapper, render plain children
  if (isInsideResponse) {
    return <>{children}</>;
  }
  return (
    <MessageResponseContext.Provider value={true}>
      <div
        style={{
          display: "flex",
          flexDirection: "row",
          height: height ? `${height * 1.6}em` : undefined,
          overflowY: height ? "hidden" : "visible",
        }}
      >
        <span
          style={{
            color: "var(--fg-muted)",
            opacity: 0.6,
            userSelect: "none",
            flexShrink: 0,
            fontFamily: "var(--font-mono)",
            paddingRight: 4,
          }}
        >
          {"  "}
          {TOOL_RESULT_ARROW}
          {" "}
        </span>
        <div style={{ flexShrink: 1, flexGrow: 1, minWidth: 0 }}>{children}</div>
      </div>
    </MessageResponseContext.Provider>
  );
}

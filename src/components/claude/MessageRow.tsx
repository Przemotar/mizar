// T328 Phase 3: 1:1 port (simplified) of claude-code/components/MessageRow.tsx
// Wrapper with an optional dot indicator (BLACK_CIRCLE) + role-based styling.
// Full claude version handles tool collapse / lookup / streaming progress —
// added incrementally in Phase 5+ as tool widgets are added.

import type { ReactNode } from "react";
import { BLACK_CIRCLE } from "@/lib/claude-figures";
import { colorFor, type ClaudeColor } from "@/lib/claude-theme";

interface Props {
  children: ReactNode;
  shouldShowDot?: boolean;
  addMargin?: boolean;
  isSelected?: boolean;
  /** Color name for the dot — default "text", or "suggestion" when selected. */
  dotColor?: ClaudeColor;
}

export function MessageRow({ children, shouldShowDot, addMargin, isSelected, dotColor }: Props) {
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "row",
        alignItems: "flex-start",
        justifyContent: "space-between",
        marginTop: addMargin ? 12 : 0,
        width: "100%",
        backgroundColor: isSelected ? colorFor("messageActionsBackground") : undefined,
      }}
    >
      <div style={{ display: "flex", flexDirection: "row", flex: 1, minWidth: 0 }}>
        {shouldShowDot && (
          <span
            style={{
              minWidth: 16,
              color: colorFor(dotColor ?? (isSelected ? "suggestion" : "text")),
              userSelect: "none",
              flexShrink: 0,
            }}
          >
            {BLACK_CIRCLE}
          </span>
        )}
        <div style={{ flex: 1, minWidth: 0 }}>{children}</div>
      </div>
    </div>
  );
}

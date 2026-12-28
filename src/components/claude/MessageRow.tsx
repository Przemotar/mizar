// One message of the conversation, with Claude Code's dot before it where the caller asks for one.
import type { ReactNode } from "react";
import { BLACK_CIRCLE } from "@/lib/claude-figures";

interface Props {
  children: ReactNode;
  shouldShowDot?: boolean;
  addMargin?: boolean;
  isSelected?: boolean;
}

export function MessageRow({ children, shouldShowDot, addMargin, isSelected }: Props) {
  return (
    <div className="lc-msg-row" data-first={addMargin || undefined} data-selected={isSelected || undefined}>
      {shouldShowDot && <span className="dot">{BLACK_CIRCLE}</span>}
      <div>{children}</div>
    </div>
  );
}

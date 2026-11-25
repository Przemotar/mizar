// T328 Phase 5: 1:1 port z claude-code/components/ToolUseLoader.tsx
// Animated dot indicator for the tool execution status (running/error/success).
// Uses a CSS keyframe animation for the blink (the claude TUI uses a useBlink hook).

import "./ToolUseLoader.css";
import { BLACK_CIRCLE } from "@/lib/claude-figures";

interface Props {
  isError?: boolean;
  isUnresolved?: boolean;
  shouldAnimate?: boolean;
}

export function ToolUseLoader({ isError, isUnresolved, shouldAnimate }: Props) {
  const color = isUnresolved
    ? "var(--fg-muted)"
    : isError
    ? "var(--lc-error)"
    : "var(--lc-success)";
  const opacity = isUnresolved ? 0.6 : 1;
  const animClass = shouldAnimate && isUnresolved ? "lc-tool-loader-blink" : "";

  return (
    <span
      className={animClass}
      style={{
        minWidth: 16,
        display: "inline-block",
        color,
        opacity,
        userSelect: "none",
      }}
    >
      {BLACK_CIRCLE}
    </span>
  );
}

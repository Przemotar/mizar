// T328 Phase 5: tool call header — 1:1 port wzorca z claude TUI.
// Format: `<ToolUseLoader> <ToolName>(<input summary>)` row.
// Per claude AssistantToolUseMessage.tsx + tools/<X>/UI.tsx renderToolUseMessage.

import type { ReactNode } from "react";
import { ToolUseLoader } from "./ToolUseLoader";
import { ToolIcon } from "../../ui/icons";

interface Props {
  toolName: string;
  /** Inline summary of the call (e.g. file path, pattern, command). */
  summary?: ReactNode;
  /** Status: running (no result yet) / error / success. */
  status?: "running" | "success" | "error";
  /** When true, animates loader (claude useBlink behavior). */
  animate?: boolean;
}

export function ToolHeader({ toolName, summary, status = "running", animate = true }: Props) {
  return (
    <div
      data-testid="tool-header"
      style={{
        display: "flex",
        flexDirection: "row",
        alignItems: "flex-start",
        gap: 8,
        margin: "4px 0 2px 0",
        fontFamily: "var(--font-body)",
        fontSize: 14,
        lineHeight: 1.5,
      }}
    >
      <ToolUseLoader
        isUnresolved={status === "running"}
        isError={status === "error"}
        shouldAnimate={animate && status === "running"}
      />
      <div style={{ flex: 1, minWidth: 0 }}>
        <ToolIcon toolName={toolName} style={{ marginRight: 5, verticalAlign: "-2px" }} />
        <span style={{ fontWeight: 590, color: "var(--fg-primary)" }}>{toolName}</span>
        {summary !== undefined && summary !== null && summary !== "" && (
          <span style={{ color: "var(--fg-secondary)" }}>
            {"("}
            {summary}
            {")"}
          </span>
        )}
      </div>
    </div>
  );
}

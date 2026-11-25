// s837 point 1 (absorbed point 6 of the s836 live-preview card): the calls that only ever need
// one line - `ToolSearch` (which tools were pulled in) and `ListAgents` (which agents exist) -
// render as a chip, the way the Skill call does, instead of a generic "Used" row that hides both
// the call and its answer behind a click.
//
// Shape, measured in ~/.claude/projects/*/*.jsonl:
//   ToolSearch  input {"query":"select:Monitor","max_results":1}
//               result content = [{type:"tool_reference", tool_name:"Monitor"}, ...]
//   ListAgents  input {} - the answer is prose, so only the call is named.
// The chip never prints a count it did not read: with no tool_reference parts it shows the query
// alone.

import { toolReferenceNames } from "@/lib/tool-result-content";
import { Wrench } from "lucide-react";

interface Props {
  toolName: string;
  input: Record<string, unknown>;
  result?: { content: string | unknown[]; isError: boolean };
}

export function InlineToolChip({ toolName, input, result }: Props) {
  const query = typeof input.query === "string" ? input.query : "";
  const names = toolReferenceNames(result?.content);
  const isError = Boolean(result?.isError);
  const accent = isError ? "var(--lc-error)" : "var(--fg-secondary)";

  return (
    <div
      data-testid="inline-tool-chip"
      style={{
        display: "inline-flex",
        alignItems: "center",
        flexWrap: "wrap",
        gap: 6,
        margin: "3px 0",
        maxWidth: "100%",
        padding: "2px 10px",
        height: "auto",
        minHeight: 22,
        borderRadius: 4,
        border: "1px solid var(--border)",
        background: "transparent",
        color: accent,
        fontSize: 12,
        fontFamily: "var(--font-body)",
      }}
      title={query ? `${toolName}: ${query}` : toolName}
    >
      <Wrench size={13} aria-hidden style={{ flexShrink: 0, verticalAlign: "-2px" }} />
      <span style={{ fontWeight: 590 }}>{toolName}</span>
      {query && (
        <span
          style={{
            fontFamily: "var(--font-mono)",
            color: "var(--fg-primary)",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            maxWidth: 320,
            minWidth: 0,
          }}
        >
          {query}
        </span>
      )}
      {names.map((name) => (
        <span
          key={name}
          style={{
            fontFamily: "var(--font-mono)",
            fontSize: 11,
            padding: "1px 6px",
            borderRadius: 4,
            border: "1px solid var(--border)",
            color: "var(--fg-secondary)",
          }}
        >
          {name}
        </span>
      ))}
      {!result && <span style={{ color: "var(--fg-muted)" }}>…</span>}
    </div>
  );
}

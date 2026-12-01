// T328 Phase 11-13: a generic tool widget for the less frequently used tools
// (MCP, Skill, ScheduleCron, RemoteTrigger, EnterPlanMode, ExitPlanMode,
// EnterWorktree, ExitWorktree, LSP, Config, Brief, TaskStop, SendMessage,
// PowerShell, ListMcpResources, ReadMcpResource).
// Header: `<ToolName>(short input summary)`
// Result: stringified content w mono pre

import { ToolHeader } from "./ToolHeader";
import { MessageResponse } from "../MessageResponse";
import { CollapsibleOutput } from "./CollapsibleOutput";
import { FallbackToolUseErrorMessage } from "./FallbackToolUseErrorMessage";
import { toolReferenceNames } from "@/lib/tool-result-content";
import { imagesStat, resultImages } from "@/lib/tool-result-images";
import { ImageStrip, stripOf } from "./ToolResultImages";
import type { RawContentBlock } from "@/lib/claude-session";

interface Props {
  toolName: string;
  /** User-facing display name override (e.g. PowerShell → "PS"). */
  displayName?: string;
  input: Record<string, unknown>;
  result?: { content: string | unknown[]; isError: boolean };
  /** Custom input summary renderer. Default: first non-empty string param. */
  renderSummary?: (input: Record<string, unknown>) => React.ReactNode;
}

export function GenericToolUI({ toolName, displayName, input, result, renderSummary }: Props) {
  const summary = renderSummary ? renderSummary(input) : defaultSummary(input);
  const status = !result ? "running" : result.isError ? "error" : "success";
  return (
    <div>
      <ToolHeader toolName={displayName ?? toolName} summary={summary} status={status} />
      {result && result.isError && (
        <FallbackToolUseErrorMessage result={result.content as string} />
      )}
      {result && !result.isError && <GenericResult result={result} />}
    </div>
  );
}

/**
 * T1759 (B contract): the summary is the call's FIRST MEANINGFUL ARGUMENT, and a list of key names
 * is not one. The known keys are tried first (they are the argument a reader wants for the tools
 * that have them); otherwise the first non-empty STRING argument is shown with its key, so an
 * unknown tool still says what it was called with. An input made only of numbers, booleans or
 * objects has no meaningful argument to show, and the row then carries the tool's name alone -
 * which `verbForTool` now guarantees is never the word "Used".
 */
function defaultSummary(input: Record<string, unknown>): string {
  const clip = (v: string) => (v.length > 80 ? v.slice(0, 80) + "\u2026" : v);
  const candidates = ["command", "name", "path", "file_path", "url", "query", "pattern", "description", "prompt", "skill"];
  for (const k of candidates) {
    if (typeof input[k] === "string" && (input[k] as string).length > 0) return clip(input[k] as string);
  }
  for (const [k, v] of Object.entries(input)) {
    if (typeof v === "string" && v.trim()) return clip(`${k}: ${v.trim()}`);
  }
  return "";
}

function GenericResult({ result }: { result: { content: string | unknown[] } }) {
  // T1748 (s832): a `tool_reference` part names a TOOL, and stringifying it printed
  // `{"type":"tool_reference","tool_name":"SendMessage"}` into the output — JSON where a name
  // belongs. ToolSearch's whole answer is made of these.
  const references = toolReferenceNames(result.content);
  const content = typeof result.content === "string"
    ? result.content
    : Array.isArray(result.content)
    ? (result.content as (RawContentBlock | null)[])
        .filter((c) => c?.type !== "tool_reference" && c?.type !== "image")
        .map((c) => c?.text ?? JSON.stringify(c))
        .join("\n")
    : JSON.stringify(result.content, null, 2);
  // T1876 item 1: an image part is drawn as the picture (an MCP screenshot), never as its JSON.
  const images = resultImages(result.content);
  if (images.length > 0) {
    return (
      <MessageResponse>
        <div style={{ minWidth: 0 }}>
          <ImageStrip images={stripOf(images)} />
          <span style={{ fontSize: 12, color: "var(--fg-muted)" }}>{imagesStat(images)}</span>
          {content.trim() && <CollapsibleOutput content={content} />}
        </div>
      </MessageResponse>
    );
  }

  if (references.length > 0) {
    return (
      <MessageResponse>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
          {references.map((name) => (
            <span
              key={name}
              style={{
                fontSize: 11,
                fontFamily: "var(--font-mono)",
                padding: "1px 6px",
                borderRadius: 4,
                border: "1px solid var(--border)",
                color: "var(--fg-secondary)",
              }}
            >
              {name}
            </span>
          ))}
          {content.trim() && <span style={{ fontSize: 12, color: "var(--fg-muted)" }}>{content.slice(0, 200)}</span>}
        </div>
      </MessageResponse>
    );
  }

  if (!content.trim()) {
    return (
      <MessageResponse height={1}>
        <span style={{ opacity: 0.6 }}>(no output)</span>
      </MessageResponse>
    );
  }

  // T569 #15: collapse-by-default — toggle reveals the full output.
  return (
    <MessageResponse>
      <CollapsibleOutput content={content} />
    </MessageResponse>
  );
}

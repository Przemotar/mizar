// T328 Phase 10: 1:1 port z claude-code/tools/AgentTool/UI.tsx
// Subagent (Task) tool — runs in background, shows description + spinner.
// Header: `Task(description)` z subagent_type if specified
// Result: agent output summary (often markdown)

import { ArrowUpRight } from "lucide-react";
import { ToolHeader } from "./ToolHeader";
import { MessageResponse } from "../MessageResponse";
import { FallbackToolUseErrorMessage } from "./FallbackToolUseErrorMessage";
import { Markdown } from "../Markdown";
import { agentDispatchResult } from "@/lib/tool-result-extras";
import { openSubagentWindow } from "@/lib/subagent-window";
import { usePaneSessionId } from "../pane-session-context";
import { DispatchFold } from "./DispatchFold";
import type { RawContentBlock } from "@/lib/claude-session";

interface Props {
  input: Record<string, unknown>;
  result?: { content: string | unknown[]; isError: boolean; meta?: Record<string, unknown> };
  /** the pane's session — the key the subagent viewer needs to find the worker's transcript. */
  sessionId?: string;
}

export function AgentToolUI({ input, result, sessionId: sessionIdProp }: Props) {
  const contextSessionId = usePaneSessionId();
  const sessionId = sessionIdProp ?? contextSessionId;
  // T1748 (s832): the dispatch result names the worker (`agentId`), says whether this call STARTED
  // one or RESUMED one, and points at its output file. The T1736 viewer has existed since s829 and
  // this row never pointed at it.
  const dispatch = agentDispatchResult(result?.meta);
  const description = String(input.description ?? "");
  const subagentType = input.subagent_type as string | undefined;
  const prompt = String(input.prompt ?? "");
  // s835 (owner): the card showed neither the MODEL nor the brief it was dispatched with, so a
  // dispatch was unreviewable from the transcript — the two facts that decide whether the dispatch
  // was right. Measured shape (CC 2.1.270): input = {description, subagent_type, model?,
  // run_in_background?, isolation?, prompt}. `model` absent is a FACT ("inherited"), not a gap.
  const model = typeof input.model === "string" && input.model.trim() ? input.model.trim() : null;
  const background = input.run_in_background === true;
  const isolation = typeof input.isolation === "string" && input.isolation.trim() ? input.isolation.trim() : null;
  const summary = (
    <span>
      <span style={{ color: "var(--fg-primary)" }}>{description}</span>
      {subagentType && (
        <span style={{ color: "var(--fg-muted)", marginLeft: 8, fontFamily: "var(--font-mono)", fontSize: 11 }}>
          [{subagentType}]
        </span>
      )}
      <span
        data-testid="agent-model"
        title={
          model
            ? "The model this dispatch asked for."
            : "The dispatch named no model, so the subagent inherits the parent session's."
        }
        style={{ color: "var(--fg-muted)", marginLeft: 8, fontFamily: "var(--font-mono)", fontSize: 11 }}
      >
        {model ?? "inherited"}
      </span>
      {background && (
        <span
          data-testid="agent-background"
          title="Dispatched with run_in_background: it answers immediately with a launch acknowledgement and keeps working; its report arrives later as a task notification."
          style={{ color: "var(--fg-muted)", marginLeft: 6, fontSize: 11 }}
        >
          background
        </span>
      )}
      {isolation && (
        <span
          data-testid="agent-isolation"
          title={`Dispatched with isolation: ${isolation}`}
          style={{ color: "var(--fg-muted)", marginLeft: 6, fontSize: 11 }}
        >
          {isolation}
        </span>
      )}
      {dispatch && (
        <span style={{ color: "var(--fg-muted)", marginLeft: 8, fontSize: 11 }}>
          {dispatch.resumed ? "resumed" : "new"}
          {dispatch.async ? " · async" : ""}
        </span>
      )}
      {dispatch?.agentId && sessionId && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            void openSubagentWindow(sessionId, dispatch.agentId!, description || dispatch.agentId!).catch(
              () => {},
            );
          }}
          title="Open this worker's own transcript"
          style={{ all: "unset", cursor: "pointer", marginLeft: 8, fontSize: 11, color: "var(--fg-primary)", textDecoration: "underline" }}
        >
          Open worker
        </button>
      )}
    </span>
  );
  const status = !result ? "running" : result.isError ? "error" : "success";

  return (
    <div>
      <ToolHeader toolName="Task" summary={summary} status={status} />
      {/* s835: the starting brief. s836 point R (owner): it reads like the thinking fold and like
          a message to a worker - the SAME component, because a spawn and a message are the same
          act at two moments. Collapsed it shows the brief's first ~120 characters instead of a
          character count; a click opens the whole thing. */}
      {prompt && (
        <MessageResponse>
          <DispatchFold
            icon={<ArrowUpRight size={12} aria-hidden />}
            lead="Spawned"
            who={subagentType ? `${subagentType} \u00b7 ${description}` : description || "agent"}
            whoTitle={[
              description ? `Dispatched as "${description}".` : "The dispatch carried no description.",
              subagentType ? `Kind: ${subagentType}.` : "The dispatch named no subagent type.",
              model ? `Model: ${model}.` : "The dispatch named no model - the subagent inherits the parent session's.",
              dispatch?.agentId ? `Agent id ${dispatch.agentId}.` : "No agent id was recorded for this dispatch.",
            ].join(" ")}
            body={prompt}
          />
        </MessageResponse>
      )}
      {!result && (
        <MessageResponse height={1}>
          <span style={{ opacity: 0.6, fontSize: 12, fontStyle: "italic" }}>
            Subagent running…
          </span>
        </MessageResponse>
      )}
      {result && result.isError && (
        <FallbackToolUseErrorMessage result={result.content as string} />
      )}
      {result && !result.isError && <AgentResult result={result} />}
    </div>
  );
}

function AgentResult({ result }: { result: { content: string | unknown[] } }) {
  const content = typeof result.content === "string"
    ? result.content
    : Array.isArray(result.content)
    ? (result.content as (RawContentBlock | null)[]).map((c) => c?.text ?? JSON.stringify(c)).join("\n")
    : JSON.stringify(result.content, null, 2);

  return (
    <MessageResponse>
      <div style={{ maxHeight: "320px", overflow: "auto" }}>
        <Markdown>{content}</Markdown>
      </div>
    </MessageResponse>
  );
}

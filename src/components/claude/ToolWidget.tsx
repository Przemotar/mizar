// T328 Phase 13: tool dispatcher routes do claude/tools UI components.
// B264 O1 (owner 2026-10-21, "remove the widgets after a measurement"): only two doors lead here -
// NewToolBody for a dispatch / question / message card and AssistantBlock for the inline tools
// (lib/inline-tools.ts) - and a full gate run with a probe on this switch (595 states) reached it
// for AskUserQuestion and SendMessage only. The per-tool widgets for Edit, Read, Write, Bash, Grep,
// Glob, WebFetch, WebSearch, TodoWrite, the Task suite, NotebookEdit, ScheduleWakeup and CronCreate
// could not be reached and are gone; every other tool is a NewActionRow.

import type { RenderedBlock } from "@/lib/claude-session";
import { AgentToolUI } from "./tools/AgentToolUI";
import { SendMessageToolUI } from "./tools/SendMessageToolUI";
import { GenericToolUI } from "./tools/GenericToolUI";
import { SkillToolUI } from "./tools/SkillToolUI";
import { InlineToolChip } from "./tools/InlineToolChip";
import { AskUserQuestionToolUI } from "./tools/AskUserQuestionToolUI";
import { PlanToolUI } from "./tools/PlanToolUI";
import { toolDisplayName } from "@/lib/conversation-new";

interface Props {
  block: Extract<RenderedBlock, { type: "tool_use" }>;
}

export function ToolWidget({ block }: Props) {
  const { toolName, input, result } = block;
  const props = { input, result };
  switch (toolName) {
    // Agent / Task — CC ≥2.1.2xx names the subagent tool "Agent"; "Task" kept for
    // older transcripts/resume (s668 R1: the rename silently degraded every subagent
    // call to the generic fallback).
    case "Agent":             return <AgentToolUI {...props} />;
    case "Task":              return <AgentToolUI {...props} />;
    // s835: a message to a worker renders as one — recipient resolved, body collapsed.
    case "SendMessage":       return <SendMessageToolUI {...props} />;
    case "Skill":             return <SkillToolUI input={input} result={result} skillBody={block.skillBody} />;
    // s837 point 1: one line, inline — never a generic "Used" fold around a single fact.
    case "ToolSearch":
    case "ListAgents":        return <InlineToolChip toolName={toolName} {...props} />;
    // s836 pt.1: the question and the answer the operator gave, not a bare "Used AskUserQuestion".
    case "AskUserQuestion":   return <AskUserQuestionToolUI {...props} toolUseId={block.toolUseId} />;
    // B786: the plan, whether he approved it, and where it was saved - as Claude Code shows it.
    case "ExitPlanMode":      return <PlanToolUI {...props} />;
    // Default: any other name still renders gracefully. Nothing routes one here today (B264).
    // B314: an MCP tool by "<server> · <tool>", as its New-style row names it.
    default:                  return <GenericToolUI toolName={toolName} displayName={toolDisplayName(toolName)} {...props} />;
  }
}

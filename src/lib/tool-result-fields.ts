// T1746 items 12 + 13 (s832) — a tool result's fields, audibly.
//
// The class the user named: "the terminal shows more than the launcher". One structural reason is
// that Claude Code keeps ADDING fields to `toolUseResult`, and the launcher learns each one only
// when a bug report arrives. `bashEditDiff` (the files a Bash command edited, 46 records in the
// s832 transcript) had been shipping for versions and rendered as nothing.
//
// So: the fields the launcher KNOWS are listed, and anything else logs exactly one line naming it.
// One line per novel field per session — a warning per occurrence would be its own kind of silence.
//
// The list is knowledge, not a contract: a field being here means "someone looked at it", not
// "it is rendered". `KNOWN_UNRENDERED` says which ones were looked at and deliberately dropped.

/** Fields a widget reads today. */
export const RENDERED_TOOL_RESULT_FIELDS = new Set<string>([
  "bashEditDiff", // Bash widget: "Updated <file> (+a -b)" per file (item 13)
  // s839 obs 4/4b — NOT a Claude Code field: the launcher writes the dropped PATHS here when CC's
  // repo-wide snapshot attached files outside this session's working directory (bash-edit-diff.ts).
  "bashEditDiffForeign",
  "stdout",
  "stderr",
  "content",
  "file",
  "filePath",
  "type",
  "structuredPatch",
  "originalFile",
  "userModified",
  "returnCodeInterpretation",
  "timedOutAfterMs",
]);

/** Fields measured in the s832 transcript that carry nothing the operator can act on. */
export const KNOWN_UNRENDERED_TOOL_RESULT_FIELDS = new Set<string>([
  "interrupted", // the pane already shows an interrupted turn
  "isImage", // the content block's own type answers this
  "noOutputExpected", // internal hint to CC's own renderer
  "oldString", // the Edit widget renders these from the tool INPUT
  "newString",
  "replaceAll",
  "description",
  "prompt",
  "status",
  "success",
  "message",
  "matches",
  "pin",
  "query",
  "bytes",
  "code",
  "codeText",
  "url",
  "result",
  "answers",
  "questions",
  "durationMs",
  "annotations",
  "agentId",
  "isAsync",
  "outputFile",
  "resumedAgentId",
  "backgroundTaskId",
  "backgroundCwdHint",
  "canReadOutputFile",
  "resolvedModel",
  "commandName",
  "total_deferred_tools",
]);

const seen = new Set<string>();

/**
 * Log once per field name that appears on a tool result and is on neither list.
 *
 * Returns the novel names so a test can assert the detector fires rather than trusting a console.
 */
export function noteUnrenderedToolResultFields(meta: Record<string, unknown>): string[] {
  const novel: string[] = [];
  for (const key of Object.keys(meta)) {
    if (RENDERED_TOOL_RESULT_FIELDS.has(key)) continue;
    if (KNOWN_UNRENDERED_TOOL_RESULT_FIELDS.has(key)) continue;
    novel.push(key);
    if (!seen.has(key)) {
      seen.add(key);
      console.warn(
        `unrendered field: ${key} — a tool result carries a field the launcher has never seen; ` +
          "Claude Code may have added something the terminal shows and this does not",
      );
    }
  }
  return novel;
}

/** Test seam — `seen` is module state so the log stays one-per-session. */
export function resetUnrenderedFieldLog(): void {
  seen.clear();
}

// The labels a tool row carries - the verb, the file name as a link, the +/- badge. Moved out of
// the Classic `ActionGroup` when that style's rendering was removed (owner 2026-09-29: New is the
// one style; the code went 2026-10-05): the tool widgets New still draws use these.

import { useExistenceVerdict, changeVerb, changeVerbTitle } from "@/lib/deleted-verdict";

/**
 * s837 point 6: the word for what happened to a file. "Deleted" is printed only when the file is
 * measurably gone - Claude Code's own `deleted` flag proved wrong on three files in the owner's
 * session (it reports the moment mid-command, not the outcome). See `lib/deleted-verdict`.
 */
export function ChangeVerb({
  claimedDeleted,
  path,
  cwd,
}: {
  claimedDeleted: boolean;
  path: string;
  cwd?: string;
}) {
  const verdict = useExistenceVerdict(path, claimedDeleted, cwd);
  return (
    <span data-testid="change-verb" title={changeVerbTitle(claimedDeleted, verdict)}>
      {changeVerb(claimedDeleted, verdict)}
    </span>
  );
}

/**
 * Past-tense verb shown as the leading label per row, matching Claude Desktop:
 * "Edited foo.tsx", "Read bar.md", "Ran $ pnpm build", "Browsed https://..."
 */
export function verbForTool(toolName: string): string {
  switch (toolName) {
    case "Write":
      return "Created";
    case "Edit":
    case "NotebookEdit":
      return "Edited";
    case "Read":
      return "Read";
    case "Bash":
    case "PowerShell":
      return "Ran";
    case "Grep":
      return "Searched";
    case "Glob":
      return "Globbed";
    case "WebFetch":
      return "Fetched";
    case "WebSearch":
      return "Searched web";
    case "Task":
    case "Agent":
      return "Delegated";
    case "TodoWrite":
      return "Updated todos";
    // s839 obs 11 (owner, 15:44): "the puzzle piece with no skill name is back" - a Skill call
    // needs its own verb.
    case "Skill":
      return "Skill";
    case "AskUserQuestion":
      return "Question";
    default:
      // L15 point 8b (owner s845 09:38): "no tool row without the tool's name". T1759 (B contract):
      // the default is the tool's OWN NAME - never the word "Used" in front of it. A block whose
      // name is missing altogether still says so.
      return toolName.trim() ? toolName.trim() : "unknown tool (tool_use)";
  }
}

// B664 (report 2026-11-26-1516: "why can a --bg session not read an artifact when a plain one can, and
// what else can it not do?"). MEASURED in the Claude Code 2.1.332 binary: a session in Claude Code's
// background - Mizar starts every new session that way (B518) - refuses instead of asking:
//  - the Artifact tool's consent asks (reading another person's artifact, changing who can see or
//    comment on one, replying to its comments): "Nothing was done. This needs a yes to: ... No one can
//    answer in this session.", even with a Mizar pane attached;
//  - every permission prompt while no client can show it: "... this session has no approval surface -
//    nobody can answer a permission prompt here - so it was denied automatically."
// The pane says what happened and how to do it anyway.

const ARTIFACT_RE = /No one can answer in this session\./;
const NO_SURFACE_RE = /this session has no approval surface/;

/** The pane's line for a tool result Claude Code refused because nobody could answer, else null. */
export function noAnswerNote(toolResult: string): string | null {
  if (ARTIFACT_RE.test(toolResult)) {
    return (
      "⚠ Claude Code refused an Artifact action that needs your yes (reading another person's artifact, " +
      "sharing, or replying to comments): a session in Claude Code's background cannot ask for it, even in a " +
      "Mizar pane. Do it from a session started in a terminal (claude), or answer it on claude.ai."
    );
  }
  if (NO_SURFACE_RE.test(toolResult)) {
    return (
      "⚠ Claude Code refused an action that needs approval: no window could show its prompt (the session " +
      "ran with nothing attached). Ask again with this pane open - its permission card takes the answer."
    );
  }
  return null;
}

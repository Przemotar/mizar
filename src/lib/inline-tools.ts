// s837 point 1 (owner smoke) + the absorbed point 6 of the s836 live-preview card.
//
// Some tool calls ARE the content of the turn, not machinery around it: the question the agent
// asked and the answer the operator picked, the skill it loaded, the tools it pulled in. Collapsed
// behind a generic "Used" row (the action group) or swallowed by an older turn's fold, the most
// decision-dense moment of a session becomes the one moment with nothing on screen.
//
// These tools therefore render STANDALONE (never collected into an action group) and are never
// foldable. Everything else keeps the existing grouping/folding behaviour.
//
// s837 point 15 (owner, screenshot 07:29): `SendMessage` was in that group too - the message to a
// worker read as "🔧 Used" with its body cut off, and the DispatchFold of round 3 point R only
// appeared after two clicks. The card is the content; it joins the list. `Agent` deliberately does
// NOT: the card's point 1 keeps the spawn inside the action group ("SendMessage/Agent -> DispatchFold
// unchanged"), and only the message was reported.

const INLINE_TOOLS: ReadonlySet<string> = new Set([
  "Skill",
  "AskUserQuestion",
  "ToolSearch",
  "ListAgents",
  "SendMessage",
  // B786: a plan he approved or turned down is the turn's content, not a step
  "ExitPlanMode",
]);

export function isInlineTool(toolName: string): boolean {
  return INLINE_TOOLS.has(toolName);
}

/**
 * B250 A16: Claude Code's own plumbing that its screen never shows - ToolSearch pulls a deferred
 * tool's schema in before the call that uses it. The conversation draws no row for it and names it
 * in no group header.
 */
const HIDDEN_TOOLS: ReadonlySet<string> = new Set(["ToolSearch"]);

export function isHiddenTool(toolName: string): boolean {
  return HIDDEN_TOOLS.has(toolName);
}

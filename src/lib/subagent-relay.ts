// T1844 - a message typed in a subagent's view. Claude Code 2.1.280 accepts a message for a
// subagent only inside its OWN terminal agents view (`Message @agent...`), and driving that view
// over the PTY was measured to start a new background session instead (see AGENTS_VIEW_DRIVE_DISABLED
// in pty-agents.ts). So the launcher does not pretend: the message goes to the MAIN session,
// labelled with the subagent it is for, and the main session relays it (SendMessage).
// B13 (2.1.284): the composer first sends straight to the subagent (lib/subagent-direct.ts); this
// relay is the fallback when Claude Code's screen does not allow that.

import type { SubagentTarget } from "@/components/claude/SubagentViewer";
import { PRODUCT } from "@/lib/product";

/** The payload the main session receives. The label comes first so it cannot be missed. */
export function relayMessage(target: SubagentTarget, text: string): string {
  const type = target.agentType ? `, type ${target.agentType}` : "";
  return (
    `[Message for subagent "${target.title}" (agent id ${target.agentId}${type}), typed in ${PRODUCT}'s view ` +
    `of that subagent. Relay it to that subagent with SendMessage; do not act on it yourself.]\n\n${text}`
  );
}

/** The composer's hint while a subagent is on screen. */
export function relayPlaceholder(target: SubagentTarget, narrow: boolean): string {
  return narrow ? "Message for this subagent" : `Message for ${target.title}`;
}

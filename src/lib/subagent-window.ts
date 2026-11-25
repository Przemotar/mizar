// T1736 (s829) — "open in new window" for the subagent viewer.
//
// T1793 (s847): the label rule, the URL rule and the open-or-focus promise live once, in
// `detached-window.ts`. What is left here is this window's DATA — its kind, params, title and
// size — and the exported names its callers already use.

import { openDetachedWindow, detachedWindowLabel, detachedWindowUrl } from "./detached-window";
import type { SubagentState } from "./subagent-view";

/** Window label for one subagent — stable, so a second click focuses instead of duplicating. */
export function subagentWindowLabel(agentId: string): string {
  return detachedWindowLabel("subagent", agentId);
}

/** The in-app URL the detached window loads. `App.tsx` branches on `?subagent=`. */
export function subagentWindowUrl(parentSessionId: string, agentId: string): string {
  return detachedWindowUrl({ subagent: agentId, parent: parentSessionId });
}

/**
 * Open (or focus) the subagent's own window. Resolves to the label used.
 *
 * Focus-don't-duplicate is deliberate: the point of this button is watching one agent while the
 * pane keeps rendering the session, and a second window on the same agent would be two views of
 * one file competing for the operator's attention.
 */
export async function openSubagentWindow(
  parentSessionId: string,
  agentId: string,
  title: string,
  /** Visual audit M11: what the opener knows from the parent transcript's report. */
  state?: SubagentState,
): Promise<string> {
  return openDetachedWindow({
    kind: "subagent",
    id: agentId,
    params: { subagent: agentId, parent: parentSessionId, ...(state ? { state } : {}) },
    title: `Subagent — ${title}`,
    width: 960,
    height: 640,
  });
}

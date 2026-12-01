// s839 obs 5 — which view a webview mounts, as one pure rule.
//
// The app serves every window from the same `index.html` and branches on the query string
// (`?subagent=`, `?ptydebug=`, `?detached=`, plus the legacy `#/detached/` fragment kept because a
// fragment inside `WebviewUrl::App` is mangled on WebView2, s672). The branch used to live inline
// in `App`, where nothing could assert it — and when an audit reported "the detached window renders
// the main shell", there was no way to separate a routing bug from a measurement bug. It was the
// measurement (see `shouldHandleDriverCommand`), and this resolver is what settles that question
// next time without a GUI.
//
// Order matters: `?subagent=` and `?ptydebug=` are the NARROWER routes — they render no pane chrome
// and adopt no session, so they must not fall through to the session-adopting detached branch.

import { SUBAGENT_STATE_LABEL, type SubagentState } from "@/lib/subagent-view";

export type WindowRoute =
  | { kind: "subagent"; agentId: string; parentSessionId: string; state?: SubagentState }
  | { kind: "ptydebug"; sessionId: string }
  | { kind: "detached"; sessionId: string }
  | { kind: "profiler" }
  | { kind: "main" };

const HASH_DETACHED = "#/detached/";

export function resolveWindowRoute(search: string, hash: string): WindowRoute {
  const q = new URLSearchParams(search);
  const subagent = q.get("subagent");
  const parent = q.get("parent");
  if (subagent && parent) {
    // Visual audit M11: the state the opener knew, so the window does not start at "running".
    const state = q.get("state");
    return {
      kind: "subagent",
      agentId: subagent,
      parentSessionId: parent,
      ...(state && state in SUBAGENT_STATE_LABEL ? { state: state as SubagentState } : {}),
    };
  }

  // B691: the profiler window adopts no session either
  if (q.get("profiler") === "1") return { kind: "profiler" };

  const ptydebug = q.get("ptydebug");
  if (ptydebug) return { kind: "ptydebug", sessionId: ptydebug };

  const detached = q.get("detached");
  if (detached) return { kind: "detached", sessionId: detached };

  if (hash.startsWith(HASH_DETACHED)) {
    const sessionId = hash.slice(HASH_DETACHED.length);
    if (sessionId) return { kind: "detached", sessionId };
  }
  return { kind: "main" };
}

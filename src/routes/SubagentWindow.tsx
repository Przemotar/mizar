// T1736 (s829) — the detached half of the ratified design: the SAME subagent view in its own
// window, "for watching in parallel" while the main pane keeps rendering the session.
//
// It is a thin shell on purpose. Everything it shows comes from `SubagentConversation`, the exact
// component the in-pane overlay renders, reading the exact same transcript file — the card's
// "Both read the same source" is enforced by there being only one implementation, not by two
// implementations being kept in step.

import { useEffect, useState } from "react";
import {
  SubagentConversation,
  SubagentFlushNote,
  SubagentViewerHeader,
  type SubagentTarget,
} from "@/components/claude/SubagentViewer";
import {
  SUBAGENT_STATE_REQUEST_EVENT,
  subagentStateEvent,
  type SubagentState,
} from "@/lib/subagent-view";

export function SubagentWindow({
  parentSessionId,
  agentId,
  initialState,
}: {
  parentSessionId: string;
  agentId: string;
  /** Visual audit M11: the state the opener knew (from the parent transcript's report). */
  initialState?: SubagentState;
}) {
  // The window is usually opened from a row that knows the title, but it can also come back from
  // the OS (a restored session, a reopened URL) knowing only the ids — so the header titles itself
  // from the SIDECAR the conversation already read, and shows the agent id until that lands.
  const [meta, setMeta] = useState<{ description: string | null; agentType: string | null } | null>(
    null,
  );
  // Visual audit M11: this window used to say "running" whatever the agent had done. It cannot
  // read the parent pane's messages, so it starts from what the opener knew and follows the main
  // window's announcements (`SubagentStrip`) when the report lands later.
  const [state, setState] = useState<SubagentState>(initialState ?? "running");
  useEffect(() => {
    let un: (() => void) | null = null;
    let cancelled = false;
    void import("@tauri-apps/api/event")
      .then(async ({ listen, emit }) => {
        const u = await listen<{ state?: SubagentState }>(subagentStateEvent(agentId), (evt) => {
          if (evt.payload?.state) setState(evt.payload.state);
        });
        // Listening first, then asking: the pane that owns the parent session answers at once.
        emit(SUBAGENT_STATE_REQUEST_EVENT, { parentSessionId, agentId }).catch(() => {});
        return u;
      })
      .then((u) => {
        if (cancelled) u();
        else un = u;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      un?.();
    };
  }, [agentId, parentSessionId]);
  const target: SubagentTarget = {
    parentSessionId,
    agentId,
    title: meta?.description ?? agentId,
    agentType: meta?.agentType ?? null,
    state,
  };
  return (
    // D6 (s829 live smoke): this route rendered the header + body directly, so
    // `[data-testid='subagent-viewer']` was absent here while present in-pane. Any assertion keyed
    // on the wrapper silently covered only half the surface. Same testid, same meaning: "you are
    // looking at a subagent".
    // B171 3b: the same `.lc-subv` frame as the in-pane view, on the top edge only (`is-window`).
    <div data-testid="subagent-viewer" className="lc-window lc-subv is-window">
      <SubagentViewerHeader target={target} />
      <SubagentConversation
        target={target}
        onMeta={(m) => setMeta({ description: m.description, agentType: m.agentType })}
      />
      <SubagentFlushNote />
    </div>
  );
}

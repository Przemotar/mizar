// T1825: what the pane tells the rest of the app about itself - the effort the subagent strip
// prints (and where it came from), the Report action's facts (T1847) and the pre-resume subagent
// dispatches in the shape the message cards read. Moved out of StreamView.tsx unchanged.

import { useSessionFactsStore } from "@/stores/sessionFactsStore";
import { useMemo } from "react";
import type { Tab } from "@/stores/tabsStore";
import type { RenderedMessage } from "@/lib/claude-session";
import type { KnownAgent } from "@/lib/agent-directory";
import type { RestoredAgent } from "@/lib/tauri";
import { useReportFactsResponder } from "@/lib/report-events";
import { lastTurnTexts } from "@/lib/report";
import type { SessionInitInfo } from "./ClaudeBanner";

export interface UsePaneFactsArgs {
  tab: Tab;
  messages: RenderedMessage[];
  initInfo: SessionInitInfo | null;
  restoredEffort: string | null;
  restoredAgents: RestoredAgent[];
}

export function usePaneFacts({ tab, messages, initInfo, restoredEffort, restoredAgents }: UsePaneFactsArgs) {
  // L12 point 1 — what the strip should print in the effort column, and where that value came
  // from. The pane's own override wins (he set it); a resumed pane with no override falls back to
  // the effort its transcript carries, which is the case that printed `?` for nine minutes.
  const paneEffortForStrip = useMemo(
    () =>
      tab.overrides.effort
        ? { paneEffort: tab.overrides.effort, paneEffortSource: "override" as const }
        : restoredEffort
          ? { paneEffort: restoredEffort, paneEffortSource: "resumed-transcript" as const }
          : { paneEffort: undefined, paneEffortSource: null },
    [tab.overrides.effort, restoredEffort],
  );
  // T1847: the Report action asks this pane for its last turn, model and effort.
  useReportFactsResponder(tab.tabId, () => ({
    ...lastTurnTexts(messages),
    // B93: a PTY session has no init record - the newest assistant record names the model.
    model: tab.session?.model ?? initInfo?.model ?? useSessionFactsStore.getState().byTab[tab.tabId]?.model ?? null,
    effort: paneEffortForStrip.paneEffort ?? useSessionFactsStore.getState().byTab[tab.tabId]?.effort ?? null,
  }));
  // L12 point 2 — the pre-resume dispatches, in the shape the message cards read agents in.
  const restoredKnownAgents = useMemo<KnownAgent[]>(
    () =>
      restoredAgents.map((a) => ({
        agentId: a.agent_id,
        agentType: a.agent_type,
        description: a.description,
        model: a.model,
      })),
    [restoredAgents],
  );
  return { paneEffortForStrip, restoredKnownAgents };
}

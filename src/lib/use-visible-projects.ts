// The projects as the user keeps them: in their order, without the hidden ones, under the name in their `.mizar.json`.
import { useMemo } from "react";
import { orderProjects } from "@/lib/project-prefs";
import type { AgentConfig } from "@/lib/tauri";
import { useAgentsStore } from "@/stores/agentsStore";
import { useProjectFileStore } from "@/stores/projectFileStore";
import { useProjectPrefsStore } from "@/stores/projectPrefsStore";

export type VisibleProject = AgentConfig & { shownName: string };

export function useVisibleProjects(): VisibleProject[] {
  const agents = useAgentsStore((s) => s.agents);
  const order = useProjectPrefsStore((s) => s.order);
  const hidden = useProjectPrefsStore((s) => s.hidden);
  const files = useProjectFileStore((s) => s.byId);
  return useMemo(() => {
    const byId = new Map(agents.map((a) => [a.id, a]));
    return orderProjects(agents.map((a) => a.id), order)
      .filter((id) => !hidden.includes(id) && byId.has(id))
      .map((id) => ({ ...byId.get(id)!, shownName: files[id]?.name ?? byId.get(id)!.label }));
  }, [agents, order, hidden, files]);
}

// One way to show a Claude Code session in a pane, by its id: the pane that already shows it comes
// forward (B659: never a second pane on one session); otherwise a pane opens on it in its folder's
// project, the folder added as one when no project holds it (B659). Used by the sidebar's Running in
// background rows and (B623) by `mizar --resume <id>`, the command Claude Code's exit hint names.

import { agentForCwd } from "@/lib/background-sessions";
import { addFolderAsProject } from "@/lib/project-added";
import { useAgentsStore } from "@/stores/agentsStore";
import { useTabsStore } from "@/stores/tabsStore";

export type OpenSessionResult = "focused" | "opened" | "no-folder";

export async function openSessionInPane(uuid: string, cwd: string | null | undefined): Promise<OpenSessionResult> {
  const tabs = useTabsStore.getState();
  const shown = tabs.tabs.find((t) => t.session?.session_id === uuid);
  if (shown) {
    tabs.landOn(shown.tabId);
    return "focused";
  }
  const agent = agentForCwd(useAgentsStore.getState().agents, cwd ?? null) ?? (cwd ? await addFolderAsProject(cwd).catch(() => null) : null);
  if (!agent) return "no-folder";
  await tabs.openTab(agent.id, agent.label, { resume_uuid: uuid, ...(cwd ? { working_dir_override: cwd } : {}) });
  return "opened";
}

// Starts a session in a new git worktree of a project: the pane is there at once with an overlay that names the step,
// the worktree and its setup command run behind it, and a pane closed meanwhile starts nothing.
import { cleanupWorktree, closeSession, createWorktreeForAgent, spawnSession } from "@/lib/tauri";
import { cleanupNote, runSetupForTab, worktreeSetupOf } from "@/lib/worktree-setup";
import { notifyNotice } from "@/components/pane/use-pane-attention";
import { useTabsStore } from "@/stores/tabsStore";

/** The branch gets a name of its own (`worktree-<project>-<time>`); renaming it is the user's Git. */
export function openInWorktree(agentId: string, agentLabel: string): void {
  const { tabs, tabsLimit } = useTabsStore.getState();
  if (tabs.length >= tabsLimit) return; // the rows that start one are off at the limit and say why
  const branchName = undefined;

  const placeholderId = `tab-wt-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  useTabsStore.setState((s) => ({
    tabs: [
      ...s.tabs,
      {
        tabId: placeholderId,
        agentId,
        label: `${agentLabel} ⎇ creating…`,
        session: null,
        status: "spawning" as const,
        overrides: {},
        // s804: the pane renders a blocking overlay off these two fields.
        spawnPhase: "worktree" as const,
        spawnStartedAt: Date.now(),
      },
    ],
    activeTabId: placeholderId,
  }));
  void (async () => {
    try {
      const path = await createWorktreeForAgent(agentId, branchName);
      // B634: the project's setup command runs in the new worktree first (its output in the
      // overlay); a failed one waits for his choice - start anyway, or remove the worktree
      const setup = worktreeSetupOf(agentId);
      if (setup.command.trim()) {
        const choice = await runSetupForTab(placeholderId, path, setup.command);
        if (choice === "closed") return; // B756: the pane went; the worktree stays, nothing starts
        if (choice === "remove") {
          const note = await cleanupWorktree(path).then(cleanupNote, (e: unknown) => String(e));
          if (note) notifyNotice({ event: "error", title: `${agentLabel}: worktree`, body: note, projectId: agentId });
          void useTabsStore.getState().closeTab(placeholderId);
          return;
        }
      }
      // s804: the two steps take visibly different times and fail for different reasons, so the
      // overlay names the one it is actually in rather than one word for the whole wait.
      useTabsStore.setState((s) => ({
        tabs: s.tabs.map((t) =>
          t.tabId === placeholderId ? { ...t, spawnPhase: "session" as const, spawnSetup: undefined } : t,
        ),
      }));
      // B756: a pane closed while its worktree was made starts no session; one closed while the
      // session started has that session ended, not left without a pane
      const paneOpen = () => useTabsStore.getState().tabs.some((t) => t.tabId === placeholderId);
      if (!paneOpen()) return;
      const session = await spawnSession(agentId, { working_dir_override: path });
      if (!paneOpen()) {
        void closeSession(session.session_id).catch(() => {});
        return;
      }
      useTabsStore.setState((s) => ({
        tabs: s.tabs.map((t) =>
          t.tabId === placeholderId
            ? {
                ...t,
                session,
                status: "ready" as const,
                label: `${agentLabel} ⎇`,
                spawnPhase: undefined,
                spawnStartedAt: undefined,
              }
            : t,
        ),
      }));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error("[AgentSidebar] worktree spawn failed:", msg);
      useTabsStore.setState((s) => ({
        tabs: s.tabs.map((t) =>
          t.tabId === placeholderId
            ? {
                ...t,
                status: "error" as const,
                errorMessage: msg,
                label: `${agentLabel} ⎇ error`,
                // The overlay must come down on failure — the error surface owns the pane now.
                spawnPhase: undefined,
                spawnStartedAt: undefined,
              }
            : t,
        ),
      }));
    }
  })();
}

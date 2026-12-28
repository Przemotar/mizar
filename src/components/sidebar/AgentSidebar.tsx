// The left panel (B911): who waits, the sessions, then what stands on its floor: projects, past conversations, the foot.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { readAgentExtras, type AgentExtended } from "@/lib/agent-extras";
import { paneSessionIds } from "@/lib/background-sessions";
import { afterProjectAdded } from "@/lib/project-added";
import { useSessionList, waitingItems } from "@/lib/session-list";
import { useAgentsStore } from "@/stores/agentsStore";
import { useClonesStore } from "@/stores/clonesStore";
import { useDetachedSessionsPoll, useDetachedSessionsStore } from "@/stores/detachedSessionsStore";
import { useInboxStore } from "@/stores/inboxStore";
import { useProjectFileStore } from "@/stores/projectFileStore";
import { useTabsStore } from "@/stores/tabsStore";
import { AddProjectDialog } from "../modals/AddProjectDialog";
import { NewEmptyProjectDialog } from "../modals/NewEmptyProjectDialog";
import { ProjectSettingsDialog } from "../modals/ProjectSettingsDialog";
import { PastConversations } from "./PastConversations";
import { Projects } from "./Projects";
import { SessionList } from "./SessionList";
import { SidebarTop, type SidebarChrome } from "./SidebarTop";
import { StarNudge } from "./StarNudge";

type Dialog = "add" | "new" | "settings";

/** From this many open sessions on the panel says how many the window still takes. */
export const OPEN_COUNT_FROM = 10;

/** The list of background sessions is read again when a pane gains or loses its session: at once, and a moment later (a
 *  session kept running by its pane's close is listed only then). */
function useReadOnPaneChange(): void {
  const ids = useTabsStore((s) => paneSessionIds(s.tabs).sort().join(","));
  const first = useRef(true);
  useEffect(() => {
    if (first.current && !ids) return;
    first.current = false;
    const read = () => void useDetachedSessionsStore.getState().refresh();
    read();
    const again = window.setTimeout(read, 2000);
    return () => window.clearTimeout(again);
  }, [ids]);
}

/** The dialogs about projects; the page a window without sessions shows asks for them by event. */
function useProjectDialogs() {
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const openTab = useTabsStore((s) => s.openTab);
  const [extras, setExtras] = useState<AgentExtended[]>([]);
  useEffect(() => {
    void readAgentExtras().then(setExtras, () => {});
    const add = () => setDialog("add");
    const fresh = () => setDialog("new");
    window.addEventListener("lc-open-add-project", add);
    window.addEventListener("lc-open-new-project", fresh);
    return () => {
      window.removeEventListener("lc-open-add-project", add);
      window.removeEventListener("lc-open-new-project", fresh);
    };
  }, []);
  const configColors = useMemo(() => Object.fromEntries(extras.map((a) => [a.id, a.color])), [extras]);
  const close = () => setDialog(null);
  const node = (
    <>
      {dialog === "new" && <NewEmptyProjectDialog onClose={close} onCreated={(p) => void useAgentsStore.getState().refresh().then(() => openTab(p.id, p.label))} />}
      {dialog === "add" && <AddProjectDialog onClose={close} onAdded={(p) => void afterProjectAdded(p)} onOpenProject={(id, label) => void openTab(id, label)} />}
      {dialog === "settings" && <ProjectSettingsDialog onClose={close} configColors={configColors} />}
    </>
  );
  return { setDialog, node };
}

export function AgentSidebar({ chrome, foot, onSearchHistory }: { chrome?: SidebarChrome; foot?: ReactNode; onSearchHistory?: () => void }) {
  const { agents, loading, error } = useAgentsStore();
  const cloning = useClonesStore((s) => s.jobs.length > 0);
  const open = useTabsStore((s) => s.tabs.length);
  const limit = useTabsStore((s) => s.tabsLimit);
  const undoing = useInboxStore((s) => s.closes.length > 0 || s.undo !== null);
  const list = useSessionList();
  const { setDialog, node } = useProjectDialogs();
  useDetachedSessionsPoll();
  useReadOnPaneChange();
  const ids = agents.map((a) => a.id).join("|");
  useEffect(() => {
    if (ids) void useProjectFileStore.getState().loadAll(ids.split("|"));
  }, [ids]);

  return (
    <aside className="lc-sidebar" data-flip="sidebar" aria-label="Sessions and projects">
      {chrome && <SidebarTop chrome={chrome} waiting={waitingItems(list).length} />}
      {loading && <div className="lc-side-msg">Loading…</div>}
      {error && <div className="lc-side-msg is-error">Error: {error}</div>}
      {list.items.length > 0 || undoing ? (
        <SessionList list={list} />
      ) : (
        <div className="lc-list">
          {agents.length === 0 && !loading && !error && !cloning && <p className="lc-side-msg" data-testid="sidebar-no-projects">Your projects will appear here.</p>}
        </div>
      )}
      {open >= OPEN_COUNT_FROM && (
        <div className="lc-side-msg" data-testid="open-count" title={open >= limit ? `${limit} sessions are open - the most this window runs at once. Close or end one to start another.` : undefined}>
          {open} of {limit} sessions open
        </div>
      )}
      <Projects onAdd={() => setDialog("add")} onNew={() => setDialog("new")} onSettings={() => setDialog("settings")} />
      <PastConversations onSearch={onSearchHistory} />
      <StarNudge />
      {foot}
      {node}
    </aside>
  );
}

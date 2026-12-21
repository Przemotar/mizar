import { openResumePicker } from "@/components/session/ResumeModal";
import { projectStatus } from "@/lib/refusal";
import { useColorOverrides, useProjectFileStore } from "@/stores/projectFileStore";
import { useState, useEffect, useMemo, useRef } from "react";
import { useAgentsStore } from "@/stores/agentsStore";
import { useCcStatusStore } from "@/stores/ccStatusStore";
import { useTabsStore } from "@/stores/tabsStore";
import { useProjectPrefsStore } from "@/stores/projectPrefsStore";
import { resolveProjectColor, orderProjects } from "@/lib/project-prefs";
import { ChevronRight, Lock, Plus, SlidersVertical } from "lucide-react";
import { clsx } from "clsx";
import { ResumeList } from "../session/ResumeList";
import { useDetachedSessionsPoll, useDetachedSessionsStore } from "@/stores/detachedSessionsStore";
import { detachedRows } from "@/lib/detached-rows";
import { paneSessionIds } from "@/lib/background-sessions";
import { ProjectRowMenu } from "./ProjectRowMenu";
import { QuietMark } from "./QuietMark";
import { StarNudge } from "./StarNudge";
import { removeProjectAfterConfirm } from "@/lib/remove-project";
import { readFromStorage as readLaunchOptions, useLaunchOptions } from "@/lib/launch-options";
import { newSessionSummary, readCcLaunchSettings, type CcLaunchSettings } from "@/lib/new-session-intent";
import { projectPick } from "@/lib/project-pick-memory";
import { ProjectSettingsDialog } from "../modals/ProjectSettingsDialog";

// T480 Phase 2c session 194: lazy load tab panels per the
// async-tab-loading pattern. A click on a tab
// shows the skeleton immediately; the chunk + IPC load asynchronously instead of
// blocking the sidebar render.
import { readAgentExtras, type AgentExtended } from "@/lib/agent-extras";
import { cleanupWorktree, closeSession, createWorktreeForAgent, spawnSession } from "@/lib/tauri";
import { notifyNotice } from "@/components/pane/use-pane-attention";
import { cleanupNote, runSetupForTab, worktreeSetupOf } from "@/lib/worktree-setup";
import { AddProjectDialog } from "../modals/AddProjectDialog";
import { afterProjectAdded } from "@/lib/project-added";
import { useNewProjectsStore } from "@/stores/newProjectsStore";
import { NewEmptyProjectDialog } from "../modals/NewEmptyProjectDialog";
import { WakeupBadge } from "../pane/WakeupChip";
import { useSessionRows } from "./SidebarSessions";
import { SessionInbox } from "./SessionInbox";
import { ProjectsAddButton } from "./ProjectsAddButton";
import { CloneRows } from "./CloneRows";
import { useClonesStore } from "@/stores/clonesStore";
import { RecentAllDialog } from "../session/RecentAllDialog";

interface SidebarProps {
  onOpenFile?: (agentId: string, path: string) => void;
  /** s672 (user): the global controls bar (quota meters + Search/Settings/View/
   *  Display/theme/account) renders as the sidebar FOOTER instead of a bottom
   *  app bar, so grid panes get the full window height. */
  footer?: React.ReactNode;
  /** B155 (A4): the first row - the traffic lights' space, the sidebar toggle, search. */
  top?: React.ReactNode;
}

// onOpenFile kept in Props for caller compatibility; the sidebar "Files" section that
// consumed it was removed (user, s672) - per-pane file access lives in the FileDrawer.
/** How long the pointer rests on Projects before the sessions above it take their own height. */
const HOLD_REST_MS = 2500;
/** Up to this many projects always fit, so the sessions above them need no cap on their height. */
const FEW_PROJECTS = 5;

export function AgentSidebar({ footer, top }: SidebarProps) {
  const { agents, loading, error } = useAgentsStore();
  const landing = useClonesStore((s) => s.landing);
  const cloneCount = useClonesStore((s) => s.jobs.length);
  const { tabs, tabsLimit, openTab, activeTabId } = useTabsStore();
  // T1877: the project row's tooltip names what a new session starts on, the skip chip included.
  const { options: launchOpts } = useLaunchOptions();
  const ccBySession = useCcStatusStore((s) => s.bySession);
  // B155: "All N ›" under Recent opens the whole cross-project list.
  const [showAllRecent, setShowAllRecent] = useState(false);
  // B866: the row of a session just opened pushed the Projects list down under the pointer (~60 px for
  // the first, 32 px for each next), so the next click hit another project. While the pointer is on
  // the list the part above it keeps its height; it takes its new one when the pointer leaves, or
  // has rested for HOLD_REST_MS (a newcomer's click leaves it there, over a list cut in half).
  const openRef = useRef<HTMLElement | null>(null);
  const [heldHeight, setHeldHeight] = useState<number | null>(null);
  const holdTimer = useRef<number | undefined>(undefined);
  const holdOpenList = () => {
    window.clearTimeout(holdTimer.current);
    setHeldHeight((h) => h ?? openRef.current?.offsetHeight ?? 0);
    holdTimer.current = window.setTimeout(() => setHeldHeight(null), HOLD_REST_MS);
  };
  const releaseOpenList = () => {
    window.clearTimeout(holdTimer.current);
    setHeldHeight(null);
  };
  useEffect(() => () => window.clearTimeout(holdTimer.current), []);
  const [agentsExt, setAgentsExt] = useState<AgentExtended[]>([]);
  const [showAddProject, setShowAddProject] = useState(false); // T223 Add-Project dialog
  const [showNewProject, setShowNewProject] = useState(false); // T1812 New empty project
  // Project settings dialog owns rename/remove/reorder/colors (user request s672);
  // the per-row pencil/X buttons moved there so rows match the mockup (dot + name + actions).
  const [showProjectSettings, setShowProjectSettings] = useState(false);
  // B152: the project row's right-click menu (where, and for which project).
  const [rowMenu, setRowMenu] = useState<{ id: string; label: string; x: number; y: number } | null>(null);
  const [rowMenuError, setRowMenuError] = useState<string | null>(null);
  // Owner principle 2026-09-28: what Claude Code's settings give a new session, per project (tooltip).
  const [launchByAgent, setLaunchByAgent] = useState<Record<string, CcLaunchSettings>>({});
  // B148: a project's `.mizar.json` colour wins over this machine's pick; its name is shown too.
  const projectColors = useColorOverrides();
  const projectFiles = useProjectFileStore((s) => s.byId);
  const agentIdsKey = agents.map((a) => a.id).join("|");
  useEffect(() => {
    if (agentIdsKey) void useProjectFileStore.getState().loadAll(agentIdsKey.split("|"));
  }, [agentIdsKey]);
  const projectOrder = useProjectPrefsStore((s) => s.order);
  const projectHidden = useProjectPrefsStore((s) => s.hidden);
  // B144: a project the Add project dialog just added reads "new" (and is scrolled to) until clicked.
  const newIds = useNewProjectsStore((s) => s.ids);
  const lastNew = newIds[newIds.length - 1];
  useEffect(() => {
    if (!lastNew) return;
    const row = Array.from(document.querySelectorAll<HTMLElement>("[data-testid='project-row']")).find(
      (el) => el.dataset.agentId === lastNew,
    );
    row?.scrollIntoView?.({ block: "nearest" });
  }, [lastNew, agentIdsKey]);
  // B129 (owner 2026-10-12, the maintainer's pick of three layouts: "Sessions"): the open sessions lead the panel.
  const sessionRows = useSessionRows();
  // mizar-running-list (his pick 27.11, C): the sessions no pane shows join the Inbox's groups
  useDetachedSessionsPoll();
  const hosted = useDetachedSessionsStore((s) => s.hosted);
  const machine = useDetachedSessionsStore((s) => s.machine);
  const detachedRead = useDetachedSessionsStore((s) => s.read);
  const paneIdsKey = useTabsStore((s) => paneSessionIds(s.tabs).sort().join(","));
  // a pane's session id arrives after its spawn: read the last-message lines for it at once.
  // B789 (C47, Mac and PC): a pane closed with Keep running left its session out of the list until
  // the next 15 s poll (the LAST pane's close did not refresh at all, and the kept session is listed
  // a moment after its pane goes): read now and again shortly after, on every change, to none too
  const firstPaneIds = useRef(true);
  useEffect(() => {
    if (firstPaneIds.current && !paneIdsKey) return;
    firstPaneIds.current = false;
    void useDetachedSessionsStore.getState().refresh();
    const again = window.setTimeout(() => void useDetachedSessionsStore.getState().refresh(), 2000);
    return () => window.clearTimeout(again);
  }, [paneIdsKey]);
  const detached = useMemo(
    () => (detachedRead ? detachedRows(hosted, machine, new Set(paneIdsKey ? paneIdsKey.split(",") : [])) : []),
    [detachedRead, hosted, machine, paneIdsKey],
  );

  // V1-c (s849): the empty state's "Add a project" buttons open the SAME dialogs the sidebar owns.
  useEffect(() => {
    const onAdd = () => setShowAddProject(true);
    const onNew = () => setShowNewProject(true);
    window.addEventListener("lc-open-add-project", onAdd);
    window.addEventListener("lc-open-new-project", onNew);
    return () => {
      window.removeEventListener("lc-open-add-project", onAdd);
      window.removeEventListener("lc-open-new-project", onNew);
    };
  }, []);

  // T302a / T1862: per-project colors + quick_actions from the launcher's own project list
  useEffect(() => {
    void readAgentExtras().then(setAgentsExt).catch(() => setAgentsExt([]));
  }, []);

  // CLAUDE.md size badge REMOVED (user, s672) - the whole per-agent size probe went
  // with it (state + IPC polling + Settings toggle), not just the icon.

  // T350 folder-browse listener removed with the Files section (s672); since B46 a markdown
  // folder link opens the folder in the system file manager instead.

  const activeTab = tabs.find((t) => t.tabId === activeTabId);
  const capacity = `${tabs.length}/${tabsLimit}`;
  // B155 (A4, owner 14:25): no counter - "N/12" shows only from 10/12; at the limit the project rows
  // (which start sessions) are disabled and their tooltip says why.
  const showCount = tabs.length >= OPEN_COUNT_FROM;
  const atLimit = tabs.length >= tabsLimit;
  const limitWhy = `${tabsLimit} sessions are open - the most this window runs at once. Close or end one to start another.`;

  // Mockup parity (s672): each project row carries an IDENTITY color dot
  // (user override -> the project's color -> stable auto-palette). Session
  // status is spoken by the text next to the label, not by the dot color.
  const identityColor = (id: string): string => {
    const ext = agentsExt.find((a) => a.id === id);
    return resolveProjectColor(id, ext?.color, projectColors[id]);
  };
  const configColors: Record<string, string | undefined> = Object.fromEntries(
    agentsExt.map((a) => [a.id, a.color]),
  );
  // Display order: persisted prefs first, remaining projects keep natural order.
  // Hidden projects are a VIEW filter (s672) - they stay configured and reachable
  // in Project settings, just not rendered as launch rows.
  const orderedIds = orderProjects(agents.map((a) => a.id), projectOrder);
  const orderedAgents = orderedIds
    .filter((id) => !projectHidden.includes(id))
    .map((id) => agents.find((a) => a.id === id))
    .filter((a): a is NonNullable<typeof a> => Boolean(a));

  // Session 122 split-button worktree spawn — synchronous placeholder push + async work.
  // The main thread is released at once, so the user sees a placeholder tab reading "creating..." instantly.
  // Session 185 ROUND 2 #24: optional branch name (prompt). Empty → default
  // auto-generated; user-supplied → sanitized backend-side.
  const spawnInWorktree = (agentId: string, agentLabel: string) => {
    const state = useTabsStore.getState();
    if (state.tabs.length >= state.tabsLimit) {
      alert(`Tab limit reached (${state.tabsLimit}).`);
      return;
    }
    // s691 (user 22:16): NO prompt — the worktree "just happens".
    // Backend auto-generates the branch name (worktree-<agent>-<timestamp>); renaming
    // a branch is a git operation the user does deliberately, not a spawn-time question.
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
  };

  const dialogs = (
    <>
      {showNewProject && (
        <NewEmptyProjectDialog
          onClose={() => setShowNewProject(false)}
          onCreated={(project) => {
            void useAgentsStore
              .getState()
              .refresh()
              .then(() => openTab(project.id, project.label));
          }}
        />
      )}
      {showAddProject && (
        <AddProjectDialog
          onClose={() => setShowAddProject(false)}
          onAdded={(project) => void afterProjectAdded(project)}
          onOpenProject={(id, label) => void openTab(id, label)}
        />
      )}
      {showProjectSettings && (
        <ProjectSettingsDialog
          onClose={() => setShowProjectSettings(false)}
          configColors={configColors}
        />
      )}
    </>
  );

  return (
    <aside className="lc-sidebar" data-flip="sidebar" data-few={agents.length <= FEW_PROJECTS ? "1" : undefined}>
      {top}
      {loading && <div className="lc-sidebar-msg">Loading…</div>}
      {error && <div className="lc-sidebar-msg is-error">Error: {error}</div>}
      {/* B129 / B155: every open session, in grid order, always at the top; scrolls from the 7th. */}
      {sessionRows.length + detached.length > 0 && (
        <section className="lc-sb-open" data-testid="sidebar-open-sessions" ref={openRef} style={heldHeight === null ? undefined : heldHeight > 0 ? { height: heldHeight, overflow: "hidden" } : { display: "none" }}>
          {/* B628 (his pick 2026-11-24, variant 2): the open sessions as an inbox - came back to
              you, working (folded), seen, then settled (D0033: only Settle). */}
          <div className="lc-sb-open-list" data-testid="sidebar-open-list">
            <SessionInbox
              rows={sessionRows}
              detached={detached}
              color={identityColor}
              headExtra={
                showCount && (
                  <span className={clsx("lc-sb-count", atLimit && "is-full")} data-testid="open-count" title={atLimit ? limitWhy : `${capacity} sessions open`}>
                    {capacity}
                  </span>
                )
              }
            />
          </div>
        </section>
      )}
      {agents.length === 0 && !loading && !error && cloneCount === 0 && (
        // B131 P1 (owner 2026-10-12): the first-run page leads (its step 1 has the buttons); the panel
        // says what will appear in it.
        <div className="lc-sidebar-empty" data-testid="sidebar-no-projects">
          <p>Your projects will appear here.</p>
        </div>
      )}
      {agents.length === 0 && cloneCount > 0 && (
        // B179 review: the first project can be a clone (the first-run page's Add project) - its
        // entry needs the list before any project is on it.
        <section className="lc-sb-proj" data-testid="sidebar-projects">
          <div className="lc-sb-head">
            <span className="label-eyebrow">Projects</span>
          </div>
          <div className="lc-sb-plist" data-testid="sidebar-project-list">
            <CloneRows />
          </div>
        </section>
      )}
      {agents.length > 0 && (
        <section
          className="lc-sb-proj"
          data-testid="sidebar-projects"
          onPointerEnter={holdOpenList}
          onPointerMove={holdOpenList}
          onPointerDown={holdOpenList}
          onPointerLeave={releaseOpenList}
        >
          {/* B155 (A4): the sliders icon (Project settings, always visible) and "+" (add an existing
              folder or a new empty project, and the launch-options line). The dashed add rows and the
              open counts are gone. */}
          <div className="lc-sb-head">
            <span className="label-eyebrow">Projects</span>
            <span className="lc-sb-head-fill" />
            <button
              type="button"
              className="lc-icon-btn is-sm"
              data-testid="project-settings-button"
              onClick={() => setShowProjectSettings(true)}
              title="Project settings: order, colours, remove"
              aria-label="Project settings"
            >
              <SlidersVertical size={16} strokeWidth={1.8} aria-hidden />
            </button>
            <ProjectsAddButton onAddExisting={() => setShowAddProject(true)} onNewEmpty={() => setShowNewProject(true)} />
          </div>
          <div className="lc-sb-plist" data-testid="sidebar-project-list">
            {orderedAgents.map((agent) => {
              const tabsForAgent = tabs.filter((t) => t.agentId === agent.id);
              const openForThis = tabsForAgent.length;
              // T1751 item 5 (s832): a refused spawn into a busy checkout is not "error" (projectStatus).
              const errorMessages = tabsForAgent.filter((t) => t.status === "error").map((t) => t.errorMessage);
              const anySpawning = tabsForAgent.some((t) => t.status === "spawning");
              const disabled = agent.locked || atLimit;
              const isActive = activeTab?.agentId === agent.id;
              const isNew = newIds.includes(agent.id);
              const limit =
                tabsForAgent
                  .map((t) => (t.session ? ccBySession[t.session.session_id]?.usageLimit : null))
                  .find((l) => l != null) ?? null;
              // B155: no "1 open" - the open sessions are listed above; an open project reads brighter.
              const status = projectStatus({ errorMessages, spawning: anySpawning, openCount: 0, limit });
              return (
                <button
                  key={agent.id}
                  type="button"
                  data-testid="project-row"
                  data-agent-id={agent.id}
                  disabled={disabled}
                  className={clsx("lc-agent-row lc-sb-prow", openForThis > 0 && "is-open", isActive && "is-active", isNew && "is-new", landing.includes(agent.id) && "is-landing")}
                  onClick={(e) => {
                    // B845: the new session's row above moves this list down, so a double click's
                    // second half landed on another project and started that one too
                    if (e.detail > 1) return;
                    if (isNew) useNewProjectsStore.getState().clear(agent.id);
                    // T1367 D2: the worktree chip makes ⎇ the DEFAULT.
                    if (readLaunchOptions().startInWorktree) {
                      spawnInWorktree(agent.id, agent.label);
                    } else {
                      void openTab(agent.id, agent.label);
                    }
                  }}
                  title={
                    agent.locked
                      ? agent.locked_reason ?? "Agent locked"
                      : atLimit
                        ? limitWhy
                        : `Open new session ${agent.label}\nStarts on: ${newSessionSummary(launchByAgent[agent.id] ?? null, launchOpts.dangerouslySkipPermissions, projectPick(agent.id))}`
                  }
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setRowMenu({ id: agent.id, label: agent.label, x: e.clientX, y: e.clientY });
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
                      e.preventDefault();
                      const r = e.currentTarget.getBoundingClientRect();
                      setRowMenu({ id: agent.id, label: agent.label, x: r.left + 24, y: r.bottom });
                    }
                  }}
                  onMouseEnter={() => {
                    // Owner principle 2026-09-28: read Claude Code's settings for this folder when the
                    // tooltip is about to show (fresh on every hover: the files may have changed).
                    void readCcLaunchSettings(agent.working_dir, true).then((v) =>
                      setLaunchByAgent((m) => (m[agent.id] === v ? m : { ...m, [agent.id]: v })),
                    );
                  }}
                >
                  {/* Mockup parity (s672): the dot is the project IDENTITY colour, not a status lamp. */}
                  {/* B236 (F13): a locked project's dot is a ring in the muted colour (it was its
                      colour at 40 % inside a 50 % row: 1.2:1 on the light sidebar) */}
                  <span className={clsx("dot", agent.locked && "is-hold")} style={agent.locked ? undefined : { background: identityColor(agent.id) }} />
                  <span className="name">{projectFiles[agent.id]?.name ?? agent.label}</span>
                  {/* T1889: a pending wakeup of one of this project's sessions, visible without its pane. */}
                  <WakeupBadge sessions={tabsForAgent.flatMap((t) => (t.session ? [{ sessionId: t.session.session_id, tabId: t.tabId }] : []))} />
                  {/* B433: a quiet rule that is not "All" leaves a bell on the row (a silent project is never a mystery). */}
                  <QuietMark projectId={agent.id} />
                  {status.text && <span className={clsx("status", status.isError && "is-error")}>{status.text}</span>}
                  {isNew && !status.text && <span className="lc-sb-new" data-testid="project-row-new">new</span>}
                  {agent.locked ? <Lock size={12} className="glyph is-lock" /> : <Plus size={12} className="glyph" aria-hidden />}
                </button>
              );
            })}
            {/* B179: a clone in progress sits where its project will land - the bottom since B238 */}
            <CloneRows />
          </div>
        </section>
      )}

      {rowMenu && (
        <ProjectRowMenu
          x={rowMenu.x}
          y={rowMenu.y}
          projectId={rowMenu.id}
          label={rowMenu.label}
          onClose={() => setRowMenu(null)}
          onSettings={() => setShowProjectSettings(true)}
          onPastSessions={() =>
            openResumePicker(rowMenu.id)
          }
          onRemove={() => {
            const target = { id: rowMenu.id, label: rowMenu.label };
            void removeProjectAfterConfirm(target).then(setRowMenuError);
          }}
        />
      )}
      {rowMenuError && (
        <div role="alert" className="lc-sidebar-msg is-error" data-testid="project-remove-error">
          Could not remove the project: {rowMenuError}
        </div>
      )}

      {/* T1872's Running in background and B459's Elsewhere on this machine are Inbox rows now
          (mizar-running-list, his pick 27.11: one list on top, not under the projects). */}
      {/* B155 (A4): Recent - three one-line rows (project, title, age or "running"), then "All N ›". */}
      <section className="lc-sb-recent" data-testid="sidebar-recent">
        <ResumeList
          compact
          maxItems={3}
          renderHeading={(total) => (
            <div className="lc-sb-head">
              <span className="label-eyebrow">Recent</span>
              <span className="lc-sb-head-fill" />
              <button type="button" className="lc-sb-all" data-testid="recent-all" onClick={() => setShowAllRecent(true)} title="Every saved session of every project">
                All {total} <ChevronRight size={11} aria-hidden />
              </button>
            </div>
          )}
        />
      </section>

      {/* s672 (user): the global controls live in the footer. */}
      {/* B631: the one-time star line sits just above the footer's meters */}
      <StarNudge />
      {footer && <div className="lc-sidebar-footer">{footer}</div>}

      {dialogs}
      {showAllRecent && <RecentAllDialog onClose={() => setShowAllRecent(false)} />}
    </aside>
  );
}

/** B155 (A4, owner 14:25): the open-sessions count shows from this many on (of the 12 limit). */
export const OPEN_COUNT_FROM = 10;

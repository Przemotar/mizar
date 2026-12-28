// The projects at the bottom of the left panel, folded until the user opens them (and then kept as left). A click on one
// starts a session in it. The block stands on the panel's floor, so nothing above it can push a row from under a click.
import { useEffect, useRef, useState } from "react";
import clsx from "clsx";
import { ChevronDown, Lock, Plus, SlidersVertical } from "lucide-react";
import { newSessionSummary, readCcLaunchSettings, type CcLaunchSettings } from "@/lib/new-session-intent";
import { useLaunchOptions } from "@/lib/launch-options";
import { projectPick } from "@/lib/project-pick-memory";
import { projectStatus } from "@/lib/refusal";
import { removeProjectAfterConfirm } from "@/lib/remove-project";
import { useProjectColorResolver } from "@/lib/use-project-color";
import { useVisibleProjects, type VisibleProject } from "@/lib/use-visible-projects";
import { useCcStatusStore } from "@/stores/ccStatusStore";
import { useClonesStore } from "@/stores/clonesStore";
import { useInboxStore } from "@/stores/inboxStore";
import { useNewProjectsStore } from "@/stores/newProjectsStore";
import { useTabsStore } from "@/stores/tabsStore";
import { openResumePicker } from "../session/ResumeModal";
import { WakeupBadge } from "../pane/WakeupChip";
import { CloneRows } from "./CloneRows";
import { ProjectRowMenu } from "./ProjectRowMenu";
import { ProjectsAddButton } from "./ProjectsAddButton";
import { QuietMark } from "./QuietMark";
import { startSession } from "./SidebarTop";

type MenuAt = { id: string; label: string; x: number; y: number };

function ProjectRow({ project: p, onMenu }: { project: VisibleProject; onMenu: (m: MenuAt) => void }) {
  const tabs = useTabsStore((s) => s.tabs).filter((t) => t.agentId === p.id);
  const full = useTabsStore((s) => (s.tabs.length >= s.tabsLimit ? s.tabsLimit : 0));
  const cc = useCcStatusStore((s) => s.bySession);
  const { options } = useLaunchOptions();
  const isNew = useNewProjectsStore((s) => s.ids.includes(p.id));
  const landing = useClonesStore((s) => s.landing.includes(p.id));
  const color = useProjectColorResolver()(p.id);
  const [settings, setSettings] = useState<CcLaunchSettings | null>(null);
  const row = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (isNew) row.current?.scrollIntoView?.({ block: "nearest" });
  }, [isNew]);
  const status = projectStatus({
    errorMessages: tabs.filter((t) => t.status === "error").map((t) => t.errorMessage),
    spawning: tabs.some((t) => t.status === "spawning"),
    openCount: 0,
    limit: tabs.map((t) => (t.session ? cc[t.session.session_id]?.usageLimit : null)).find((l) => l != null) ?? null,
  });
  const title = p.locked
    ? (p.locked_reason ?? "This project is locked")
    : full
      ? `${full} sessions are open - the most this window runs at once. Close or end one to start another.`
      : `New session in ${p.label}\nStarts on: ${newSessionSummary(settings, options.dangerouslySkipPermissions, projectPick(p.id))}`;
  return (
    <button
      ref={row}
      type="button"
      data-testid="project-row"
      data-agent-id={p.id}
      disabled={p.locked || full > 0}
      className={clsx("lc-proj", tabs.length > 0 && "is-open", isNew && "is-new", landing && "is-landing")}
      style={{ ["--p" as string]: color }}
      title={title}
      onClick={(e) => {
        if (e.detail > 1) return; // a double click starts one session, not two
        if (isNew) useNewProjectsStore.getState().clear(p.id);
        startSession(p.id, p.label);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        onMenu({ id: p.id, label: p.label, x: e.clientX, y: e.clientY });
      }}
      onKeyDown={(e) => {
        if (e.key !== "ContextMenu" && !(e.key === "F10" && e.shiftKey)) return;
        e.preventDefault();
        const r = e.currentTarget.getBoundingClientRect();
        onMenu({ id: p.id, label: p.label, x: r.left + 24, y: r.bottom });
      }}
      // what a session here starts on, read when the tooltip is about to show: the files may have changed
      onMouseEnter={() => void readCcLaunchSettings(p.working_dir, true).then(setSettings)}
    >
      <span className={clsx("dot", p.locked && "is-hold")} aria-hidden>{!p.locked && <Plus size={13} />}</span>
      <span className="name">{p.shownName}</span>
      <WakeupBadge sessions={tabs.flatMap((t) => (t.session ? [{ sessionId: t.session.session_id, tabId: t.tabId }] : []))} />
      <QuietMark projectId={p.id} />
      {status.text && <span className={clsx("status", status.isError && "is-error")}>{status.text}</span>}
      {isNew && !status.text && <span className="status" data-testid="project-row-new">new</span>}
      {p.locked && <Lock size={12} aria-hidden />}
    </button>
  );
}

export function Projects({ onAdd, onNew, onSettings }: { onAdd: () => void; onNew: () => void; onSettings: () => void }) {
  const projects = useVisibleProjects();
  const open = useInboxStore((s) => s.open.projects);
  const toggleFold = useInboxStore((s) => s.toggleFold);
  const clones = useClonesStore((s) => s.jobs.length);
  const newest = useNewProjectsStore((s) => s.ids.at(-1));
  const [menu, setMenu] = useState<MenuAt | null>(null);
  const [error, setError] = useState<string | null>(null);
  // a project just added, or a clone on its way, is something to see: the list opens
  useEffect(() => {
    if ((newest || clones > 0) && !useInboxStore.getState().open.projects) toggleFold("projects");
  }, [newest, clones, toggleFold]);
  if (projects.length === 0 && clones === 0) return null;
  return (
    <section className="lc-side-block" aria-label="Projects" data-testid="sidebar-projects">
      <div className="lc-side-head">
        <button type="button" className="lc-group is-fold" data-testid="projects-fold" aria-expanded={open} onClick={() => toggleFold("projects")}>
          Projects<span className="n">{projects.length}</span><ChevronDown size={13} aria-hidden className="chev" />
        </button>
        {open && (
          <button type="button" className="ui-ib" data-testid="project-settings-button" onClick={onSettings} title="Project settings: order, colours, remove" aria-label="Project settings">
            <SlidersVertical size={14} aria-hidden />
          </button>
        )}
        <ProjectsAddButton onAddExisting={onAdd} onNewEmpty={onNew} />
      </div>
      {open && (
        <div className="lc-projs" data-testid="sidebar-project-list">
          {projects.map((p) => <ProjectRow key={p.id} project={p} onMenu={setMenu} />)}
          <CloneRows />
        </div>
      )}
      {menu && (
        <ProjectRowMenu
          x={menu.x}
          y={menu.y}
          projectId={menu.id}
          label={menu.label}
          onClose={() => setMenu(null)}
          onSettings={onSettings}
          onPastSessions={() => openResumePicker(menu.id)}
          onRemove={() => void removeProjectAfterConfirm({ id: menu.id, label: menu.label }).then(setError)}
        />
      )}
      {error && <div role="alert" className="lc-side-msg is-error" data-testid="project-remove-error">Could not remove the project: {error}</div>}
    </section>
  );
}

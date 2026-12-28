// The left panel's first row: how many sessions wait (a click, or Ctrl/Cmd+J, goes to the next one), search, a new session,
// and the fold. Its empty parts drag the window; on macOS the window's own lights stand at its left.
import { Check, PanelLeft, Plus, Search } from "lucide-react";
import { goToNextWaiting } from "@/lib/open-session-item";
import { openInWorktree } from "@/lib/open-in-worktree";
import { readFromStorage as readLaunchOptions } from "@/lib/launch-options";
import { formatShortcut, SIDEBAR_SHORTCUT } from "@/lib/platform-keys";
import { useProjectColorResolver } from "@/lib/use-project-color";
import { useVisibleProjects } from "@/lib/use-visible-projects";
import { useTabsStore } from "@/stores/tabsStore";
import { Kbd } from "../ui/Kbd";
import { Menu, MenuGroup, MenuItem } from "../ui/Menu";

export interface SidebarChrome {
  isMac: boolean;
  /** A column of the window; false = the panel slid in over the panes. */
  pinned: boolean;
  onToggle: () => void;
  onSearch: () => void;
}

/** A new session of a project, as the launch options say: in its folder or in a new worktree. */
export function startSession(id: string, label: string): void {
  if (readLaunchOptions().startInWorktree) openInWorktree(id, label);
  else void useTabsStore.getState().openTab(id, label);
}

function NewSession() {
  const projects = useVisibleProjects();
  const colorOf = useProjectColorResolver();
  const full = useTabsStore((s) => s.tabs.length >= s.tabsLimit);
  if (projects.length === 0) return null;
  return (
    <Menu
      align="start"
      trigger={
        <button type="button" className="ui-ib" data-testid="new-session" aria-label="New session" title={full ? "The window holds no more sessions: close one first" : "New session"} disabled={full}>
          <Plus size={16} aria-hidden />
        </button>
      }
    >
      <MenuGroup label="New session in">
        {projects.map((p) => (
          <MenuItem key={p.id} disabled={p.locked} icon={<span className="lc-dot" style={{ background: colorOf(p.id) }} />} onSelect={() => startSession(p.id, p.label)}>
            {p.label}
          </MenuItem>
        ))}
      </MenuGroup>
    </Menu>
  );
}

export function SidebarTop({ chrome, waiting }: { chrome: SidebarChrome; waiting: number }) {
  return (
    <div className="lc-side-top" data-testid="sidebar-top-row" data-tauri-drag-region data-platform={chrome.isMac ? "mac" : "other"}>
      <button
        type="button"
        className="lc-next"
        data-testid="next-waiting"
        data-n={waiting}
        disabled={waiting === 0}
        title={waiting ? `Go to the next session that needs you (${formatShortcut("Mod+J")})` : undefined}
        onClick={goToNextWaiting}
      >
        <span className="n" key={waiting}>{waiting || <Check size={13} aria-hidden />}</span>
        <span className="words">{waiting === 0 ? "Nobody is waiting" : waiting === 1 ? "needs you" : "need you"}</span>
        {waiting > 0 && <Kbd keys="Mod+J" />}
      </button>
      <span className="fill" data-tauri-drag-region />
      <button type="button" className="ui-ib" data-testid="sidebar-search" onClick={chrome.onSearch} title={`Search sessions, files and actions (${formatShortcut("Mod+K")})`} aria-label="Search">
        <Search size={15} aria-hidden />
      </button>
      <NewSession />
      <button type="button" className="ui-ib" data-testid="sidebar-toggle" aria-pressed={chrome.pinned} onClick={chrome.onToggle}
        title={chrome.pinned ? `Hide sidebar (${SIDEBAR_SHORTCUT})` : `Pin the sidebar (${SIDEBAR_SHORTCUT})`} aria-label={chrome.pinned ? "Hide sidebar" : "Show sidebar"}>
        <PanelLeft size={15} aria-hidden />
      </button>
    </div>
  );
}

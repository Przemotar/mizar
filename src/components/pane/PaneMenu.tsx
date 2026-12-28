// The pane's "more" menu: its panels, what one does with the conversation, and the end of the session.
import { useState } from "react";
import {
  AppWindow, ChevronsDownUp, ChevronsUpDown, Columns2, Download, Ellipsis, Folder, Gauge, GitBranch, Mail, Maximize2,
  PanelBottom, PanelRight, Power, Settings2, Slash, Smartphone, SquareArrowOutUpRight, SquareTerminal, X,
} from "lucide-react";
import { endTabWithConfirm } from "@/lib/close-guard";
import { exportConversation, hasSidePanel, toggleSidePanel } from "@/lib/pane-actions";
import { joinRemoteControl, remoteControlBlock, remoteControlGuardNow } from "@/lib/remote-control";
import type { AgentExtended } from "@/lib/agent-extras";
import { placementKey, useArtifactsStore } from "@/stores/artifactsStore";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import { usePaneExpandStore } from "@/stores/paneExpandStore";
import { markUnread } from "@/stores/paneSignalStore";
import { useTabsStore, type Tab } from "@/stores/tabsStore";
import { Menu, MenuCheck, MenuGroup, MenuItem, MenuRadios } from "../ui/Menu";

const PLACEMENTS = [
  { value: "right", label: "On the right", icon: <PanelRight size={14} /> },
  { value: "below", label: "Below the conversation", icon: <PanelBottom size={14} /> },
  { value: "column", label: "As its own column", icon: <Columns2 size={14} /> },
] as const;

export interface PaneMenuProps {
  tab: Tab;
  agent: AgentExtended | undefined;
  /** The session is in Remote Control. */
  remote: boolean;
  /** A quiet, seen session can be lit up again until it is picked up. */
  canMarkUnread: boolean;
  onOpenViewSettings: () => void;
  /** Into a window of its own; the header's button for it is hidden in a narrow pane. */
  onDetach: () => void;
  onOpenTerminal?: () => void;
  /** Runs one of the project's quick actions. */
  onChipClick?: (cmd: string) => void;
}

export function PaneMenu(props: PaneMenuProps) {
  return (
    <Menu
      trigger={
        <button type="button" className="ui-ib ctrl" title="More actions" aria-label="More actions">
          <Ellipsis size={15} aria-hidden />
        </button>
      }
    >
      <PaneMenuBody {...props} />
    </Menu>
  );
}

/** Mounted only while the menu is open, so its store reads cost a closed menu nothing. */
function PaneMenuBody({ tab, agent, remote, canMarkUnread, onOpenViewSettings, onDetach, onOpenTerminal, onChipClick }: PaneMenuProps) {
  const sid = tab.session?.session_id ?? null;
  const allOpen = usePaneExpandStore((s) => (sid ? (s.bySession[sid]?.open ?? false) : false));
  const artifacts = useArtifactsStore((s) => (sid ? (s.bySession[sid]?.entries.length ?? 0) : 0));
  const artOpen = useArtifactsStore((s) => Boolean(s.panelByTab[tab.tabId]?.open));
  const artPlacement = useArtifactsStore((s) => s.placementBySession[placementKey(tab.tabId, sid)] ?? "right");
  // a pane saved with the older "diff" panel opens the repo view
  const repoOpen = hasSidePanel(tab, "repo") || hasSidePanel(tab, "diff");
  const toggleRepo = () => {
    if (!repoOpen) return toggleSidePanel(tab, "repo");
    const tabs = useTabsStore.getState();
    tabs.removeSidePanel(tab.tabId, "repo");
    tabs.removeSidePanel(tab.tabId, "diff");
  };
  const toggleArtifacts = () => {
    const st = useArtifactsStore.getState();
    if (artOpen) st.closePanel(tab.tabId);
    else st.openPanel(tab.tabId, sid, "artifacts");
  };
  const quick = agent?.quick_actions ?? [];
  return (
    <>
      <MenuGroup label="Panels">
        <MenuCheck icon={<Folder size={14} />} checked={hasSidePanel(tab, "files")} onToggle={() => toggleSidePanel(tab, "files")}>Files</MenuCheck>
        {sid && <MenuCheck icon={<Gauge size={14} />} checked={hasSidePanel(tab, "context")} onToggle={() => toggleSidePanel(tab, "context")}>Context</MenuCheck>}
        {sid && <MenuCheck icon={<GitBranch size={14} />} checked={repoOpen} onToggle={toggleRepo}>Repository</MenuCheck>}
        <MenuCheck icon={<AppWindow size={14} />} checked={artOpen} onToggle={toggleArtifacts} disabled={!sid && !artOpen} value={artifacts || "none in this session"} testId="menu-artifacts">Artifacts</MenuCheck>
      </MenuGroup>
      {artOpen && (
        <MenuGroup label="Side panel">
          <MenuRadios value={artPlacement} options={[...PLACEMENTS]} onChange={(v) => useArtifactsStore.getState().setPlacement(placementKey(tab.tabId, sid), v)} />
          <MenuItem icon={<Maximize2 size={14} />} onSelect={() => useArtifactsStore.getState().setFilled(tab.tabId, true)}>Fill the grid</MenuItem>
          <MenuItem icon={<X size={14} />} onSelect={() => useArtifactsStore.getState().closePanel(tab.tabId)}>Close panel</MenuItem>
        </MenuGroup>
      )}
      <MenuGroup label="Conversation">
        <MenuItem icon={<Settings2 size={14} />} onSelect={onOpenViewSettings}>View settings…</MenuItem>
        {sid && (
          <MenuItem icon={allOpen ? <ChevronsDownUp size={14} /> : <ChevronsUpDown size={14} />} onSelect={() => usePaneExpandStore.getState().setAll(sid, !allOpen)}>
            {allOpen ? "Collapse all" : "Expand all"}
          </MenuItem>
        )}
        {sid && <MenuItem icon={<Download size={14} />} onSelect={() => exportConversation(sid, "download")}>Export conversation (.md)</MenuItem>}
        {canMarkUnread && <MenuItem icon={<Mail size={14} />} onSelect={() => markUnread(tab.tabId)}>Mark as unread</MenuItem>}
        {sid && <RemoteControlRow tab={tab} remote={remote} />}
        <MenuItem icon={<SquareArrowOutUpRight size={14} />} onSelect={onDetach}>Pop out to a window</MenuItem>
        {onOpenTerminal && <MenuItem icon={<SquareTerminal size={14} />} onSelect={onOpenTerminal}>Terminal</MenuItem>}
      </MenuGroup>
      {quick.length > 0 && (
        <MenuGroup label="Quick actions">
          {quick.map((cmd) => <MenuItem key={cmd} icon={<Slash size={14} />} onSelect={() => onChipClick?.(cmd)}>{cmd}</MenuItem>)}
        </MenuGroup>
      )}
      {sid && (
        <MenuGroup>
          <MenuItem icon={<Power size={14} />} onSelect={() => endTabWithConfirm(tab.tabId)}>End session</MenuItem>
        </MenuGroup>
      )}
    </>
  );
}

/** Joining Remote Control types `/remote-control` into the session, so the row says why it cannot (a turn runs, a card
 *  is up, text waits in the box); it cannot be left from here, only with the session's end. */
function RemoteControlRow({ tab, remote }: { tab: Tab; remote: boolean }) {
  // drawn again when what the guard reads changes under the open menu
  usePaneActivityStore((s) => `${s.menuOpenByTab[tab.tabId] ? 1 : 0}:${s.byTab[tab.tabId]?.lastActivityTs ?? 0}:${s.byTab[tab.tabId]?.lastEndTurnTs ?? 0}`);
  const [error, setError] = useState<string | null>(null);
  const blocked = remote ? null : remoteControlBlock(remoteControlGuardNow(tab));
  const why = error ?? blocked;
  return (
    <MenuCheck
      icon={<Smartphone size={14} />}
      checked={remote}
      disabled={blocked !== null}
      onToggle={() => { if (!remote) void joinRemoteControl(tab).then(setError); }}
      note={why ?? "this session in claude.ai/code and the app"}
      title={remote ? "On for this session until it ends" : why ?? "Turn on Remote Control for this session"}
      testId="menu-remote-control"
    >
      Remote Control
    </MenuCheck>
  );
}

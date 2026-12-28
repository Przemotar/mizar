// A pane's header, one row: whose session it is (the project's colour, sign and name, the title), its one status, what
// it changed, and the pane's buttons, which show when the pointer or the keyboard is on the pane. Its look: pane.css.
import { useState } from "react";
import { ChevronDown, GripVertical, Maximize2, Minimize2, Minus, SquareArrowOutUpRight, X } from "lucide-react";
import { inkOn, tabAgentName, tabInitials } from "@/lib/agent-initials";
import type { AgentExtended } from "@/lib/agent-extras";
import type { AttentionState } from "@/lib/attention-state";
import type { PaneSignal } from "@/lib/pane-signal";
import { formatShortcut } from "@/lib/platform-keys";
import { projectTextColorCss } from "@/lib/project-prefs";
import { isRemoteOn, useRemoteControlStore } from "@/lib/remote-control";
import { takeBack } from "@/lib/take-back";
import type { PaneGripProps } from "@/lib/use-pane-drag";
import { useProjectColorResolver } from "@/lib/use-project-color";
import type { Tab } from "@/stores/tabsStore";
import { ChangesChip } from "../changes/ChangesChip";
import { openResumePicker } from "../session/ResumeModal";
import { PaneMenu } from "./PaneMenu";
import { PaneState } from "./PaneState";
import { RemoteMark } from "./RemoteMark";
import { SessionTitle } from "./SessionTitle";
import { SharedChip } from "./SharedChip";
import { ViewSettings } from "./ViewSettings";
import { WakeupChip } from "./WakeupChip";

interface Props {
  tab: Tab;
  agent: AgentExtended | undefined;
  /** The one status, and the clock and cache behind its tooltip (PaneShell counts both). */
  attention: AttentionState;
  signal?: PaneSignal;
  notifyEnabled: boolean;
  onToggleNotify: () => void;
  onDetach: () => void;
  onClose: () => void;
  /** This pane fills the window; the others keep running behind it. */
  isSolo?: boolean;
  onToggleSolo?: () => void;
  onMinimize?: () => void;
  /** Opens the user's own terminal on this session. */
  onOpenTerminal?: () => void;
  onChipClick?: (cmd: string) => void;
  /** The pointer handlers that move the pane; absent where it has nowhere to go (alone, or in its own window). */
  gripProps?: PaneGripProps;
  /** The empty parts of the header move the window: in the top row, alone, and in a window of its own. */
  dragsWindow?: boolean;
}

export function PaneHeader({
  tab, agent, attention, signal, notifyEnabled, onToggleNotify, onDetach, onClose, isSolo = false, onToggleSolo, onMinimize,
  onOpenTerminal, onChipClick, gripProps, dragsWindow = true,
}: Props) {
  const name = tabAgentName(tab);
  const color = useProjectColorResolver()(agent?.id ?? tab.agentId);
  const session = tab.session;
  const remote = useRemoteControlStore((s) => isRemoteOn(session, s.joined, s.links));
  const remoteLink = useRemoteControlStore((s) => (session ? (s.links[session.session_id] ?? null) : null));
  const [viewSettings, setViewSettings] = useState(false);
  // Tauri moves the window only from an element that carries the attribute itself, so the words and buttons keep their clicks
  const drag = dragsWindow ? true : undefined;

  return (
    <div className="lc-pane-header" style={{ ["--agent-color" as string]: color }}>
      <span className="lc-pane-sweep" aria-hidden />
      <div className="lc-pane-header-row1" data-tauri-drag-region={drag}>
        <span className="lc-ph-sign" data-grip={gripProps ? "1" : undefined}>
          <span className="lc-agent-badge" data-testid="pane-agent-badge" aria-hidden style={{ background: color, color: inkOn(color) }}>
            {tabInitials(tab)}
          </span>
          {gripProps && (
            <span className="drag-grip" title="Drag to move the pane: into a gap to insert it there, onto a pane to swap" aria-hidden {...gripProps}>
              <GripVertical size={14} />
            </span>
          )}
        </span>
        <span className="agent" title={name} style={{ color: projectTextColorCss(color) }}>{name}</span>
        <SessionTitle tab={tab} agentNames={[name, agent?.id ?? tab.agentId]} />
        {(tab.kind ?? "session") === "session" && (
          <button
            type="button"
            className="ui-ib ctrl lc-ph-past"
            data-testid="pane-past-sessions"
            aria-label={`Past sessions of ${name}`}
            title={`Past sessions of ${name}`}
            onClick={(e) => {
              e.stopPropagation();
              openResumePicker(tab.agentId);
            }}
          >
            <ChevronDown size={13} aria-hidden />
          </button>
        )}
        <PaneState state={attention} signal={signal} />
        <span className="lc-ph-fill" aria-hidden data-tauri-drag-region={drag} />
        {/* what gives way first when the pane is narrow: a part that does not fit wraps out of sight */}
        <span className="lc-head-extras" data-testid="pane-head-extras">
          {session && <ChangesChip tab={tab} />}
          {session && <WakeupChip sessionId={session.session_id} workingDir={session.working_dir} tabId={tab.tabId} />}
          {tab.sharedSince !== undefined && <SharedChip since={tab.sharedSince} onTakeBack={() => void takeBack(tab, () => {})} />}
          {remote && <RemoteMark link={remoteLink} />}
        </span>
        <span className="lc-ph-btns">
          {onMinimize && (
            <button type="button" className="ui-ib ctrl" onClick={onMinimize} data-testid="pane-minimize" aria-label="Minimize this pane to the dock"
              title={`Minimize to the dock - the session keeps running (${formatShortcut("Mod+Shift+M")})`}>
              <Minus size={15} aria-hidden />
            </button>
          )}
          <button type="button" className="ui-ib ctrl" onClick={onDetach} data-testid="pane-popout" aria-label="Pop out to a separate window" title="Pop out to a separate window">
            <SquareArrowOutUpRight size={14} aria-hidden />
          </button>
          <button type="button" className="ui-ib ctrl" onClick={onToggleSolo} data-testid="pane-fullwindow" aria-label={isSolo ? "Restore the grid" : "Full window"} aria-pressed={isSolo}
            title={isSolo ? "Restore the grid (the other sessions kept running)" : "Full window - the other sessions keep running"}>
            {isSolo ? <Minimize2 size={14} aria-hidden /> : <Maximize2 size={14} aria-hidden />}
          </button>
          <PaneMenu
            tab={tab}
            agent={agent}
            remote={remote}
            canMarkUnread={attention.kind === "quiet" && attention.ageMs !== null}
            onOpenViewSettings={() => setViewSettings(true)}
            onDetach={onDetach}
            onOpenTerminal={onOpenTerminal}
            onChipClick={onChipClick}
          />
          <button type="button" className="ui-ib ctrl" onClick={onClose} title="Close the pane" aria-label="Close session">
            <X size={15} aria-hidden />
          </button>
        </span>
        <ViewSettings open={viewSettings} onOpenChange={setViewSettings} paneSounds={{ on: notifyEnabled, toggle: onToggleNotify }} />
      </div>
    </div>
  );
}

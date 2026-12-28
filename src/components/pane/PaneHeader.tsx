import { endTabWithConfirm } from "@/lib/close-guard";
import { openResumePicker } from "@/components/session/ResumeModal";
import { useState, useRef, useEffect } from "react";
import { tabInitials, tabAgentName, inkOn } from "@/lib/agent-initials";
import {
  Check, ChevronDown, ChevronsDownUp, ChevronsUpDown, Download, Ellipsis, Folder, Smartphone,
  Gauge, GitBranch, GripVertical, Mail, Maximize2, Minimize2, Minus, Settings2, Power, Slash, SquareArrowOutUpRight, SquareTerminal, X,
  AppWindow, Columns2, PanelBottom, PanelRight,
} from "lucide-react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { useTabsStore } from "@/stores/tabsStore";
import type { Tab } from "@/stores/tabsStore";
import { exportConversation, hasSidePanel, toggleSidePanel } from "@/lib/pane-actions";
import type { AgentExtended } from "@/lib/agent-extras";
import type { ClaudeCliOptions } from "@/lib/claude-cli-help";
import { useProjectColorResolver } from "@/lib/use-project-color";
import { isRemoteOn, joinRemoteControl, remoteControlBlock, remoteControlGuardNow, useRemoteControlStore } from "@/lib/remote-control";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import { projectTextColorCss } from "@/lib/project-prefs";
import { ViewSettings } from "./ViewSettings";
import { WakeupChip } from "./WakeupChip";
import { RemoteMark } from "./RemoteMark"; // B545
import { SharedChip } from "./SharedChip"; // B610
import { takeBack } from "@/lib/take-back";
import { ChangesChip } from "../changes/ChangesChip"; // B430
import type { AttentionState } from "@/lib/attention-state";
import { useArtifactsStore, placementKey } from "@/stores/artifactsStore";
import { cacheLine } from "@/lib/pane-signal";
import type { PaneSignal } from "@/lib/pane-signal";
import { Kbd } from "../ui/Kbd";
import { formatShortcut } from "@/lib/platform-keys";
import { usePaneExpandStore } from "@/stores/paneExpandStore";
import { markUnread } from "@/stores/paneSignalStore";
import type { PaneGripProps } from "@/lib/use-pane-drag";

/**
 * T1876 item 4: the pane's "Expand all / Collapse all" command. The first press expands: the default is a mixed state (B415: a finished
 * turn's groups folded, the running turn's open, row bodies closed) the owner wants to leave towards "everything open" while testing.
 */
function useExpandAll(tab: Tab): { available: boolean; allOpen: boolean; toggle: () => void } {
  const sessionId = tab.session?.session_id;
  const allOpen = usePaneExpandStore((s) => (sessionId ? (s.bySession[sessionId]?.open ?? false) : false));
  return {
    available: Boolean(sessionId),
    allOpen,
    toggle: () => {
      if (sessionId) usePaneExpandStore.getState().setAll(sessionId, !allOpen);
    },
  };
}

interface Props {
  tab: Tab;
  agent: AgentExtended | undefined;
  /** T1367: no longer used by the header (controls moved to the statusline); kept optional
   * so existing call sites stay valid. */
  cliOptions?: ClaudeCliOptions | null;
  /** B88/B89: working / waiting, its age and the cache colour (PaneShell's clock); the attention
   *  tooltip adds the cache line from it. */
  signal?: PaneSignal;
  /** B155 (A4): the one attention state (needs you / working / subagent / error) - the header's
   *  status. B264 O17: required; the older state dot and badges that ran without it are gone. */
  attention: AttentionState;
  notifyEnabled: boolean;
  onDetach: () => void;
  onClose: () => void;
  /** s792 solo/zoom: fills the window with this pane; siblings keep running off-screen. */
  isSolo?: boolean;
  onToggleSolo?: () => void;
  /** T1828: minimize this pane to the dock (it keeps running). */
  onMinimize?: () => void;
  onToggleNotify: () => void;
  /** s837 point 22 (owner): docks the session's raw terminal as a grid tile beside this pane; the
   *  tile pops out into its own window (B72: the menu's only terminal entry). */
  onDockRawTerminal?: () => void;
  onChipClick?: (cmd: string) => void;
  /** B224: the grip's pointer handlers (`usePaneDrag`); absent = no grip (solo, a pop-out window: nowhere to go). */
  gripProps?: PaneGripProps;
  /** B213: the empty parts of the header drag the window (top row, pop-out; default) or, false, nothing. */
  dragsWindow?: boolean;
}

/**
 * T302a: pane header z 2 rows.
 *  Row 1 (always 28px): breadcrumb [agent / session-title ⌄] + ready badge + ctrls
 *  Row 2 (auto-hide, slide-down 32px on hover/focus): chips + 3 mode dropdowns
 */
export function PaneHeader({
  tab,
  agent,
  signal,
  attention,
  notifyEnabled,
  onDetach,
  onClose,
  isSolo = false,
  onToggleSolo,
  onMinimize,
  onToggleNotify,
  onDockRawTerminal,
  onChipClick,
  gripProps,
  dragsWindow = true,
}: Props) {
  // s672: unified project identity color (same source as the sidebar dot).
  const projectColor = useProjectColorResolver();
  // B134 (the maintainer's pick "Both"): the agent's colour on the header and its initials make the pane
  // recognisable among many.
  const agentColor = projectColor(agent?.id ?? tab.agentId);
  // B433: the session is in Remote Control (started with it, or joined from the ⋯ menu).
  const remote = useRemoteControlStore((s) => isRemoteOn(tab.session, s.joined, s.links));
  // B545: the link Claude Code gave, held by the mark
  const remoteLink = useRemoteControlStore((s) => (tab.session ? s.links[tab.session.session_id] ?? null : null));
  // T1837: the view-settings popover, opened from the ⋯ menu.
  const [viewSettingsOpen, setViewSettingsOpen] = useState(false);

  // B213 (owner 2026-10-18, after looking at the Claude app, which does not move panes at all): a
  // pane moves ONLY by its grip; the header's empty parts are the window's (top row) or nothing.
  // B224: the grip starts a pointer drag (the pane itself becomes the card, `use-pane-drag.ts`).

  return (
    <div
      className="lc-pane-header lc-pane-identity"
      style={{ ["--agent-color" as string]: agentColor }}
    >
      {/* B241: the working band's own clipping box (shell.css), under the row */}
      <span className="lc-pane-sweep" aria-hidden />
      {/* B155: no top bar - the empty parts of the header (the row and the crumb's free space) drag
          the window. Tauri starts a window drag only when the pressed element itself carries the
          attribute, so the title, badge and buttons keep their own clicks. B213: only in the top
          row (and a pop-out, solo); a pane moves by its grip alone (owner 2026-10-18). */}
      <div className="lc-pane-header-row1" data-tauri-drag-region={dragsWindow ? true : undefined}>
        {gripProps && (
          <span
            className="drag-grip"
            title="Drag to move the pane: into a gap to insert it there, onto a pane to swap"
            aria-hidden
            {...gripProps}
          >
            <GripVertical size={14} />
          </span>
        )}
        {/* B155 (A4): no state dot - the status after the title says it once. */}
        <span className="crumb" data-tauri-drag-region={dragsWindow ? true : undefined}>
          <span
            className="lc-agent-badge"
            data-testid="pane-agent-badge"
            aria-hidden
            style={{ background: agentColor, color: inkOn(agentColor) }}
          >
            {tabInitials(tab)}
          </span>
          {/* B321: the label its initials come from (what the left panel prints), not the id. */}
          <span className="agent" title={tabAgentName(tab)} style={{ color: projectTextColorCss(projectColor(agent?.id ?? tab.agentId)) }}>
            {tabAgentName(tab)}
          </span>
          <span className="sep-slash">/</span>
          <SessionTitleEditable tab={tab} agentNames={[tabAgentName(tab), agent?.id ?? tab.agentId]} />
          {/* MZ-4 2b (the scorecard's S2 / S9: a newcomer clicks this chevron for the project's past
              sessions, and it did nothing): it opens the project's past sessions; a pick opens beside. */}
          {(tab.kind ?? "session") === "session" ? (
            <button
              type="button"
              className="chevron lc-chevron-btn"
              data-testid="pane-past-sessions"
              aria-label={`Past sessions of ${tabAgentName(tab)}`}
              title={`Past sessions of ${tabAgentName(tab)}`}
              onClick={(e) => {
                e.stopPropagation();
                openResumePicker(tab.agentId);
              }}
            >
              <ChevronDown size={12} aria-hidden />
            </button>
          ) : (
            <span className="chevron"><ChevronDown size={12} aria-hidden /></span>
          )}
          {/* B155 (A4): the one status after the title (PaneShell always computes it). */}
          <PaneAttention attention={attention} signal={signal} />
          {/* B414: the crumb is display: contents (shell.css), so its parts give way one by one
              against the chip and the controls; this fills the free space (and drags the window). */}
          <span className="crumb-fill" aria-hidden data-tauri-drag-region={dragsWindow ? true : undefined} />
        </span>
        {/* T1367 final (user-ratified variant A): header = ONE row, max 3 icons + ⋯ overflow.
            Everything that was a cryptic 10-icon strip lives in the labeled menu below;
            the perm/eff/view dropdowns moved to the statusline (quiet text-controls). */}
        {/* s792 SOLO — a CLICKABLE control, not only the Ctrl+M binding. The user works with the
            mouse ("we do not need keyboard support - I never use it myself"),
            so a keyboard-only affordance would have shipped a feature he could not reach. That
            outranks the "max 3 icons" guideline from the T1367 spec: an unreachable control is a
            worse violation of that spec's intent than a fourth glyph. */}
        {/* T1889: the session's scheduled wakeup (fire time + countdown), when it has one. */}
        {/* B433 (variant 3's mark): this session shows in claude.ai/code and the Claude app. */}
        {/* B531 (owner 2026-11-18: the pane's buttons matter more than the changes and the remote
            mark): both sit in one box that gives way before the controls - what does not fit wraps
            out of sight (shell.css .lc-head-extras), the chip first, then the mark. */}
        <span className="lc-head-extras" data-testid="pane-head-extras">
        {tab.sharedSince !== undefined && <SharedChip since={tab.sharedSince} onTakeBack={() => void takeBack(tab, () => {})} />}
        {remote && <RemoteMark link={remoteLink} />}
        {/* B430 (Changes view, docs/redesign/b430): the "± N files +a −r" chip once the session wrote a
            file; a click opens the view over the pane body, a second click (or Esc) returns. */}
        {tab.session && <ChangesChip tab={tab} />}
        </span>
        {tab.session && <WakeupChip sessionId={tab.session.session_id} workingDir={tab.session.working_dir} tabId={tab.tabId} />}
        <ViewSettings
          open={viewSettingsOpen}
          onOpenChange={setViewSettingsOpen}
          paneSounds={{ on: notifyEnabled, toggle: onToggleNotify }}
        />
        {/* B128 (owner 2026-10-12: "Expand all - I don't use it either; remove it from here"):
            the header button is gone; the command stays in the pane's ... menu. */}
        {/* T1828: minimize to the dock - a real button with a 24 px target (the dock chip then
            shows whether the session is working or waiting for him). */}
        {onMinimize && (
          <button
            type="button"
            className="ctrl ctrl-target"
            onClick={onMinimize}
            data-testid="pane-minimize"
            aria-label="Minimize this pane to the dock"
            title={`Minimize to the dock - the session keeps running (${formatShortcut("Mod+Shift+M")})`}
          >
            <Minus size={14} aria-hidden />
          </button>
        )}
        {/* T1837 (owner s849 13:14): pop out and full window stay VISIBLE at every width, next to
            minimize; the right panel, session settings and raw terminal live in the ⋯ menu. */}
        <button
          type="button"
          className="ctrl ctrl-target"
          onClick={onDetach}
          data-testid="pane-popout"
          aria-label="Pop out to a separate window"
          title="Pop out to a separate window"
        >
          <SquareArrowOutUpRight size={14} aria-hidden />
        </button>
        <button
          type="button"
          className="ctrl ctrl-target"
          onClick={onToggleSolo}
          data-testid="pane-fullwindow"
          aria-label={isSolo ? "Restore the grid" : "Full window"}
          aria-pressed={isSolo}
          title={isSolo ? "Restore the grid (the other sessions kept running)" : "Full window - the other sessions keep running"}
          style={isSolo ? { color: "var(--chip-on)" } : undefined}
        >
          {isSolo ? <Minimize2 size={14} aria-hidden /> : <Maximize2 size={14} aria-hidden />}
        </button>
        <PaneOverflowMenu
          tab={tab}
          agent={agent}
          canMarkUnread={attention.kind === "quiet" && attention.ageMs !== null}
          onDockRawTerminal={onDockRawTerminal}
          onChipClick={onChipClick}
          onOpenViewSettings={() => setViewSettingsOpen(true)}
          remote={remote}
        />
        {/* L004 finding 19 (audit s853): a span could not be reached with Tab and had no name. */}
        <button type="button" className="ctrl ctrl-target" onClick={onClose} title="Close the pane" aria-label="Close session">
          <X size={14} aria-hidden />
        </button>
      </div>
    </div>
  );
}

/** T1367: the ⋯ overflow — labeled entries instead of a strip of unlabeled glyphs.
 *  B72 (owner 2026-10-06, option A of the canvas "Pane menu options", trimmed): three groups and
 *  nothing that lives better elsewhere. Copy and the message jumps moved to the
 *  Ctrl+K palette (the jumps also to Alt+↑ / Alt+↓), the pane's sounds to View settings, the
 *  per-pane usage column to the Context panel's header (and Settings), and the Trace panel is gone
 *  (the Context panel shows what loaded, per turn). */
function PaneOverflowMenu({
  tab,
  agent,
  onDockRawTerminal,
  onChipClick,
  onOpenViewSettings,
  canMarkUnread = false,
  remote = false,
}: {
  tab: Tab;
  agent: AgentExtended | undefined;
  onDockRawTerminal?: () => void;
  onChipClick?: (cmd: string) => void;
  onOpenViewSettings?: () => void;
  /** B371: a quiet, seen session can be marked unread (it lights up until he picks it up). */
  canMarkUnread?: boolean;
  /** B433: the session is in Remote Control. */
  remote?: boolean;
}) {
  const expandAll = useExpandAll(tab);
  // B72: each panel row opens and closes its own panel. "Toggle right panel" opened Files and
  // closed EVERY open panel, which its name did not say. A stored "diff" panel is the repo view (B61).
  const hasFiles = hasSidePanel(tab, "files");
  const hasContextPanel = hasSidePanel(tab, "context");
  const hasRepo = hasSidePanel(tab, "repo") || hasSidePanel(tab, "diff");
  // B158: the session's artifacts - "Artifacts N", "none in this session" at 0 (B872: the row still opens the
  // panel, which lists the project's earlier sessions too); the panel's placement.
  const sid = tab.session?.session_id ?? null;
  const artCount = useArtifactsStore((s) => (sid ? s.bySession[sid]?.entries.length ?? 0 : 0));
  const artOpen = useArtifactsStore((s) => Boolean(s.panelByTab[tab.tabId]?.open));
  const artPlacement = useArtifactsStore((s) => s.placementBySession[placementKey(tab.tabId, sid)] ?? "right");
  const toggleRepo = () => {
    if (!hasRepo) return toggleSidePanel(tab, "repo");
    const tabs = useTabsStore.getState();
    tabs.removeSidePanel(tab.tabId, "repo");
    tabs.removeSidePanel(tab.tabId, "diff");
  };
  // Audit L5 (s850): the menu was 15 flat rows with the state written into the labels ("Mute
  // notifications", "Usage details inline: on", "View: Normal  (current)") and glyphs appended
  // ("Jump to previous message  <arrow>"). Now: labelled groups, a lucide icon per row, a
  // right-aligned Kbd where a shortcut exists, and state as a check mark on a checkbox / radio row.
  const itemStyle: React.CSSProperties = {
    fontSize: 12, padding: "5px 8px", borderRadius: 6, cursor: "pointer",
    outline: "none", color: "var(--fg-secondary)",
    display: "flex", alignItems: "center", gap: 8,
  };
  const iconSlot = (icon: React.ReactNode) => (
    <span aria-hidden style={{ display: "inline-flex", width: 14, flexShrink: 0, color: "var(--fg-muted)" }}>{icon}</span>
  );
  const item = (icon: React.ReactNode, label: string, onSelect: () => void, key?: string, shortcut?: string) => (
    <DropdownMenu.Item key={key ?? label} onSelect={onSelect} style={itemStyle} className="lc-menu-item">
      {iconSlot(icon)}
      <span style={{ flex: 1 }}>{label}</span>
      {shortcut && <Kbd keys={shortcut} end />}
    </DropdownMenu.Item>
  );
  const check = (
    <DropdownMenu.ItemIndicator style={{ display: "inline-flex", marginLeft: "auto", color: "var(--fg-primary)" }}>
      <Check size={13} aria-hidden />
    </DropdownMenu.ItemIndicator>
  );
  const checkItem = (icon: React.ReactNode, label: string, checked: boolean, onToggle: () => void, key?: string, extra?: React.ReactNode) => (
    <DropdownMenu.CheckboxItem
      key={key ?? label}
      checked={checked}
      onSelect={(e) => {
        e.preventDefault();
        onToggle();
      }}
      style={itemStyle}
      className="lc-menu-item"
    >
      {iconSlot(icon)}
      <span style={{ flex: 1 }}>{label}</span>
      {extra}
      {check}
    </DropdownMenu.CheckboxItem>
  );
  const radioItem = (icon: React.ReactNode, value: string, label: string) => (
    <DropdownMenu.RadioItem key={value} value={value} style={itemStyle} className="lc-menu-item">
      {iconSlot(icon)}
      <span style={{ flex: 1 }}>{label}</span>
      {check}
    </DropdownMenu.RadioItem>
  );
  const group = (label: string) => (
    <DropdownMenu.Label
      style={{
        padding: "6px 8px 2px", fontSize: 11, fontWeight: 590, letterSpacing: "0.06em",
        textTransform: "uppercase", color: "var(--fg-muted)",
      }}
    >
      {label}
    </DropdownMenu.Label>
  );
  const separator = <DropdownMenu.Separator style={{ height: 1, background: "var(--border)", margin: "4px 4px" }} />;
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button type="button" className="ctrl ctrl-target" title="More actions" aria-label="More actions">
          <Ellipsis size={14} aria-hidden />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={4}
          style={{
            minWidth: 220, padding: 6, borderRadius: 10, zIndex: 60,
            background: "var(--bg-elevated)", border: "1px solid var(--border-strong)",
            boxShadow: "var(--shadow-popover)",
          }}
        >
          {group("Panels")}
          {checkItem(<Folder size={14} />, "Files", hasFiles, () => toggleSidePanel(tab, "files"), "panel-files")}
          {tab.session && checkItem(<Gauge size={14} />, "Context", hasContextPanel, () => toggleSidePanel(tab, "context"), "panel-context")}
          {tab.session && checkItem(<GitBranch size={14} />, "Repository", hasRepo, toggleRepo, "panel-repo")}
          <DropdownMenu.CheckboxItem
            key="panel-artifacts"
            checked={artOpen}
            disabled={!sid && !artOpen}
            data-testid="menu-artifacts"
            onSelect={(e) => {
              e.preventDefault();
              const st = useArtifactsStore.getState();
              if (artOpen) st.closePanel(tab.tabId);
              else st.openPanel(tab.tabId, sid, "artifacts");
            }}
            style={{ ...itemStyle, opacity: !sid && !artOpen ? 0.5 : 1 }}
            className="lc-menu-item"
          >
            {iconSlot(<AppWindow size={14} />)}
            <span style={{ flex: 1 }}>Artifacts</span>
            {/* the space keeps the row's text "Artifacts none in this session" / "Artifacts 4" (screen readers,
                selectors); a flex container drops it visually */}
            {" "}
            <span style={{ fontSize: 11, color: "var(--fg-muted)", fontFamily: "var(--font-mono)" }}>{artCount === 0 ? "none in this session" : artCount}</span>
            {check}
          </DropdownMenu.CheckboxItem>
          {artOpen && (
            <>
              {separator}
              {group("Side panel")}
              <DropdownMenu.RadioGroup
                value={artPlacement}
                onValueChange={(v) => useArtifactsStore.getState().setPlacement(placementKey(tab.tabId, sid), v as "right" | "below" | "column")}
              >
                {radioItem(<PanelRight size={14} />, "right", "On the right")}
                {radioItem(<PanelBottom size={14} />, "below", "Below the conversation")}
                {radioItem(<Columns2 size={14} />, "column", "As its own column")}
              </DropdownMenu.RadioGroup>
              {item(<Maximize2 size={14} />, "Fill the grid", () => useArtifactsStore.getState().setFilled(tab.tabId, true), "art-fill")}
              {item(<X size={14} />, "Close panel", () => useArtifactsStore.getState().closePanel(tab.tabId), "art-close")}
            </>
          )}
          {separator}
          {group("Conversation")}
          {onOpenViewSettings && item(<Settings2 size={14} />, "View settings…", onOpenViewSettings, "view-settings")}
          {/* B128: Expand all lives here only (its header button is gone). */}
          {expandAll.available &&
            item(
              expandAll.allOpen ? <ChevronsDownUp size={14} /> : <ChevronsUpDown size={14} />,
              expandAll.allOpen ? "Collapse all" : "Expand all",
              expandAll.toggle,
              "expand-all",
            )}
          {tab.session && item(<Download size={14} />, "Export conversation (.md)", () => exportConversation(tab.session!.session_id, "download"), "export")}
          {canMarkUnread && item(<Mail size={14} />, "Mark as unread", () => markUnread(tab.tabId), "mark-unread")}
          {/* B433 (the maintainer's pick, variant 3): Remote Control per session. A running session joins with
              Claude Code's own /remote-control; once on it stays on for the session's life (the
              launcher does not drive Claude Code's disconnect screen), so the row then only says so.
              Review (HIGH): never while a menu is on screen (the CR would answer it), a turn runs or
              the session is starting - the row says why instead. */}
          {tab.session && (
            <RemoteControlItem tab={tab} remote={remote} itemStyle={itemStyle} iconSlot={iconSlot} check={check} />
          )}
          {onDockRawTerminal && (
            <>
              {separator}
              {group("Diagnostics")}
              {/* The terminal docks as a grid tile beside the pane; the tile pops out into its own window. */}
              {onDockRawTerminal && item(<SquareTerminal size={14} />, "Terminal", onDockRawTerminal, "terminal")}
            </>
          )}
          {(agent?.quick_actions?.length ?? 0) > 0 && (
            <>
              {separator}
              {group("Quick actions")}
              {agent!.quick_actions!.map((cmd) => item(<Slash size={14} />, cmd, () => onChipClick?.(cmd), `qa-${cmd}`))}
            </>
          )}
          {tab.session && <>{separator}{item(<Power size={14} />, "End session", () => endTabWithConfirm(tab.tabId), "end-session")}</>/* B932: the X leaves it running, this ends it */}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/** B433: the ⋯ menu's Remote Control row. Mounted only while the menu is open, so its store reads
 *  cost nothing the rest of the time. */
function RemoteControlItem({
  tab,
  remote,
  itemStyle,
  iconSlot,
  check,
}: {
  tab: Tab;
  remote: boolean;
  itemStyle: React.CSSProperties;
  iconSlot: (icon: React.ReactNode) => React.ReactNode;
  check: React.ReactNode;
}) {
  // re-render on the guard's inputs (a card opening or a turn starting while the menu is up)
  usePaneActivityStore((s) => `${s.menuOpenByTab[tab.tabId] ? 1 : 0}:${s.byTab[tab.tabId]?.lastActivityTs ?? 0}:${s.byTab[tab.tabId]?.lastEndTurnTs ?? 0}`);
  const [error, setError] = useState<string | null>(null);
  const blocked = remote ? null : remoteControlBlock(remoteControlGuardNow(tab));
  const why = error ?? blocked;
  return (
    <DropdownMenu.CheckboxItem
      key="remote-control"
      checked={remote}
      disabled={blocked !== null}
      data-testid="menu-remote-control"
      data-blocked={blocked ?? undefined}
      onSelect={(e) => {
        e.preventDefault();
        if (remote) return;
        void joinRemoteControl(tab).then(setError);
      }}
      style={{ ...itemStyle, alignItems: "flex-start", opacity: blocked ? 0.55 : 1 }}
      className="lc-menu-item"
      title={remote ? "On for this session until it ends" : why ?? "Turn on Remote Control for this session"}
    >
      {iconSlot(<Smartphone size={14} />)}
      <span style={{ flex: 1, display: "flex", flexDirection: "column", gap: 1 }}>
        Remote Control
        <span style={{ fontSize: 11, color: "var(--fg-muted)" }}>{why ?? "this session in claude.ai/code and the app"}</span>
      </span>
      {check}
    </DropdownMenu.CheckboxItem>
  );
}

/**
 * T438 (session 185 ROUND 3 #5): inline double-click rename of the pane label.
 * Variant A from the HTML mockup — fastest UX. Enter / blur saves, Esc cancels.
 * Max 60 chars (filesystem-safe + grid layout truncation friendly).
 */
function SessionTitleEditable({ tab, agentNames }: { tab: Tab; agentNames: string[] }) {
  const renameTab = useTabsStore((s) => s.renameTab);
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState<string>(tab.sessionTitle ?? tab.label);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editing]);

  // Sync the value when tab.label changes externally (e.g. after a session-ready
  // suffix update or a recovery snapshot restore).
  useEffect(() => {
    if (!editing) setValue(tab.sessionTitle ?? tab.label);
  }, [tab.sessionTitle, tab.label, editing]);

  const commit = () => {
    const trimmed = value.trim().slice(0, 60);
    if (trimmed && trimmed !== (tab.sessionTitle ?? tab.label)) {
      renameTab?.(tab.tabId, trimmed);
    } else {
      setValue(tab.sessionTitle ?? tab.label);
    }
    setEditing(false);
  };

  const cancel = () => {
    setValue(tab.sessionTitle ?? tab.label);
    setEditing(false);
  };

  // B321: a title that is only the crumb's name (the label) or the id is no title of its own.
  const untitled = agentNames.includes((tab.sessionTitle ?? tab.label).trim());
  if (editing) {
    return (
      <input
        ref={inputRef}
        className="session-title session-title--editing"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commit();
          } else if (e.key === "Escape") {
            e.preventDefault();
            cancel();
          }
          e.stopPropagation();
        }}
        maxLength={60}
        title="Enter = save, Esc = cancel. Max 60 characters."
        style={{
          background: "var(--bg-base)",
          border: "1px solid var(--border-strong)",
          borderRadius: 4,
          padding: "1px 6px",
          color: "var(--fg-primary)",
          fontSize: "inherit",
          fontFamily: "inherit",
          outline: "none",
          minWidth: 120,
          boxShadow: "0 0 0 2px var(--rename-field-halo)",
        }}
      />
    );
  }
  return (
    <span
      className="session-title"
      onDoubleClick={(e) => {
        e.stopPropagation();
        setEditing(true);
      }}
      title="Double-click to rename"
      style={{ cursor: "text", ...(untitled ? { color: "var(--fg-muted)" } : {}) }}
    >
      {/* B131 P8 (owner 2026-10-12): before Claude names it, a session read "alpha / alpha". */}
      {untitled ? "new session" : tab.sessionTitle ?? tab.label}
    </span>
  );
}


/**
 * B217 (SPEC § 4, replacing B155's amber pill): the header's status after the title is a word, one
 * style for every state, never a pill and never amber: "question · 2m", "your turn · 14m",
 * "working 0:42", "subagent 0:05 · you can write"; "error" stays red. Ready says nothing. The warmth
 * is on the pane root (PaneShell), not here. A shortenable tail (" · you can write") sits in its own
 * span carrying the short form in `data-short` (" · writable"), so a narrow header can swap it in CSS
 * (`::after { content: attr(data-short) }`) without changing the word's text.
 */
function PaneAttention({ attention, signal }: { attention: AttentionState; signal?: PaneSignal }) {
  // B250 B21 (owner pick 2026-10-19): a quiet pane says "idle", muted, so an empty header never
  // reads as an unknown state.
  if (attention.kind === "quiet") {
    if (!attention.label) return null;
    return (
      <span className="lc-attn is-quiet" data-testid="pane-signal" data-kind="quiet" data-attn-kind="quiet" title={attention.title}>
        {attention.label}
        {attention.note && <span className="lc-attn-note" data-testid="pane-signal-note">{` · ${attention.note}`}</span>}
      </span>
    );
  }
  const kind = attention.why ? (attention.why === "decision" ? "decision" : "waiting") : attention.kind;
  const title =
    attention.why && signal && signal.ageMs !== null
      ? `${attention.title}\n${cacheLine(signal.ageMs, signal.ttlMs)}`
      : attention.title;
  const tail = attention.tail && attention.label.endsWith(attention.tail) ? attention.tail : undefined;
  const head = tail ? attention.label.slice(0, -tail.length) : attention.label;
  return (
    <span
      className={attention.kind === "error" ? "lc-attn is-error" : "lc-attn"}
      data-testid="pane-signal"
      data-kind={kind}
      data-attn-kind={attention.kind}
      title={title}
    >
      {head}
      {tail && (
        <span className="lc-attn-tail" data-short={attention.tailShort}>
          {tail}
        </span>
      )}
      {/* B372: a background command after a finished turn - a quiet grey note, never the word */}
      {attention.note && <span className="lc-attn-note" data-testid="pane-signal-note">{` · ${attention.note}`}</span>}
    </span>
  );
}

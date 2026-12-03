// Root shell: the route switch (main window, a detached pane, a subagent's window, the PTY debug
// window) and the main window's layout. B83: the behaviour lives in lib/app-shell/ (shortcuts, the
// close guard, file drop, theme, session bridges, window / backend events) and components/app/.

import { ProfilerWindow } from "@/components/profiler/ProfilerWindow";
import { startIpcFeedResponder } from "@/lib/profiler-ipc-feed";
import { useEffect, useState, useCallback, lazy, Suspense } from "react";
import { Group as PanelGroup, Panel, Separator as PanelResizeHandle } from "react-resizable-panels";
import { ReportDialogHost } from "./components/modals/ReportDialog";
import { ConfirmHost } from "@/components/modals/ConfirmHost";
import { DefaultPromptDialogHost } from "@/components/modals/DefaultPromptDialog";
import { SystemPromptEditorHost } from "@/components/modals/SystemPromptEditor";
import { ModelPicker } from "@/components/pane-input/ModelPicker";
import { EffortPicker } from "@/components/pane-input/EffortPicker";
import { ClaudeMissingGate } from "@/components/app/ClaudeMissingGate";
import { CcVersionBanner, LaunchWarningBanner } from "@/components/app/CcVersionBanner";
import { InAppNotices } from "@/components/app/InAppNotices";
import { LiveProfilingBanner } from "@/components/app/LiveProfilingBanner";
import { CrashRecoveredBanner } from "@/components/app/CrashRecoveredBanner";
import { StallNotice } from "@/components/app/StallNotice";
import { UiDriverBridge } from "@/components/app/UiDriverBridge";
import { EmptyState } from "@/components/app/EmptyState";
import { PlanModeBanners } from "@/components/app/PlanModeBanners";
import { CcInspector, type CcInspectorTab } from "@/components/diagnostics/CcInspector";
import { PerfHud } from "@/components/diagnostics/PerfHud";
import { AgentSidebar } from "@/components/sidebar/AgentSidebar";
import { CommandPalette } from "@/components/command-palette/CommandPalette";
import { GridLayout } from "@/components/pane/GridLayout";
import { PaneDock } from "@/components/pane/PaneDock";
import { AppBar } from "@/components/top-bar/AppBar";
import { SidebarTopRow, HiddenSidebarCluster, WindowCaptionButtons, useAttentionWindowTitle, useTaskbarAttention } from "@/components/shell/ShellChrome";
import { isMacPlatform } from "@/lib/platform-keys";
import { useSidebarPin } from "@/components/shell/useSidebarPin";
import { useArtifactsStore } from "@/stores/artifactsStore";
import { ResumeModal } from "@/components/session/ResumeModal";
import { SkillPreviewPanel, SkillPopupModal, type SkillPreviewData } from "@/components/files/SkillPreview";
import { AuthOnboardingModal } from "@/components/onboarding/AuthOnboardingModal";
import { DetachedView } from "@/routes/DetachedView";
import { SubagentWindow } from "@/routes/SubagentWindow";
import { PtyDebugWindow } from "@/routes/PtyDebugWindow";
import { resolveWindowRoute } from "@/lib/window-route";
import { initThemeVariant, followThemeAcrossWindows } from "@/lib/theme-variants";
import { initMotionPref } from "@/lib/motion";
import { useChromeFlip } from "@/lib/animate-layout";
import { fetchClaudeCliOptions, type ClaudeCliOptions } from "@/lib/claude-cli-help";
import { readAgentExtras, type AgentExtended } from "@/lib/agent-extras";
import { rightPaneMode } from "@/lib/narrow-layout";
import { getSessionCwd } from "@/lib/session-cwd";
import { previewCwd, previewTab, type FilePreviewDetail } from "@/lib/file-preview-origin";
import { ptyAutoWrite } from "@/lib/pty-auto-write";
import { bindWindowFocus, useWindowFocusStore } from "@/stores/windowFocusStore";
import { startAppHiddenWatch } from "@/lib/app-hidden";
import { useAgentsStore } from "@/stores/agentsStore";
import { isSessionTab, useTabsStore } from "@/stores/tabsStore";
import { startDraftKeeping } from "@/lib/draft-prune";
import { startAutoCheck } from "@/stores/releaseUpdateStore";
import { useGlobalShortcuts } from "@/lib/app-shell/global-shortcuts";
import { useWindowCloseGuard } from "@/lib/app-shell/use-window-close-guard";
import { useFileDrop } from "@/lib/app-shell/use-file-drop";
import { useThemeToggle } from "@/lib/app-shell/use-theme-toggle";
import { useStatusApi } from "@/lib/app-shell/use-status-api";
import { useSessionBridges } from "@/lib/app-shell/use-session-bridges";
import { startIdleDetach } from "@/lib/idle-detach";
import { useWindowEvent } from "@/lib/app-shell/use-window-event";
import { shouldReloadOnFocus } from "@/lib/app-shell/reload-on-focus";
import { startIdleBackgroundExit } from "@/lib/idle-background";
import { startPaneYield } from "@/lib/pane-yield";

// T1761: THE HEAVY OVERLAYS MOUNT WHEN THEY OPEN, each code-split: rendered with an `open` prop they
// sat in the ENTRY chunk (80 kB of source) and their hooks kept running (CrossPaneSearch re-rendered
// on every tab change). Their shortcuts live in the shell's handlers, so nothing is lost while closed.
const ShortcutsHelp = lazy(() =>
  import("@/components/command-palette/ShortcutsHelp").then((m) => ({ default: m.ShortcutsHelp })),
);
const SettingsDialog = lazy(() =>
  import("@/components/settings/SettingsDialog").then((m) => ({ default: m.SettingsDialog })),
);
const RuntimeDiagnostics = lazy(() =>
  import("@/components/diagnostics/RuntimeDiagnostics").then((m) => ({ default: m.RuntimeDiagnostics })),
);
const CrossPaneSearch = lazy(() =>
  import("@/components/command-palette/CrossPaneSearch").then((m) => ({ default: m.CrossPaneSearch })),
);
// FileDrawer pulls CodeMirror + 5 language packs (~620KB gzip). Lazy so the initial bundle stays
// small until the user actually opens a file.
const FileDrawer = lazy(() =>
  import("@/components/files/FileDrawer").then((m) => ({ default: m.FileDrawer })),
);

function useHashRoute(): string {
  const [hash, setHash] = useState<string>(() =>
    typeof window !== "undefined" ? window.location.hash : "",
  );
  useWindowEvent("hashchange", () => setHash(window.location.hash));
  return hash;
}

export default function App() {
  const hash = useHashRoute();
  const [authOk, setAuthOk] = useState(false);
  const onAuthenticated = useCallback(() => setAuthOk(true), []);

  // Apply the remembered light / dark look on boot (B190: an old variant id maps to one of them).
  useEffect(() => {
    initThemeVariant();
    // Audit M12: every window (main and detached) follows a theme change made in another one.
    const stopTheme = followThemeAcrossWindows();
    // T1851: the Motion setting, applied at boot and followed across windows.
    const stopMotion = initMotionPref();
    return () => {
      stopTheme();
      stopMotion();
    };
  }, []);

  // `resolveWindowRoute` (s839): `?subagent=<agentId>&parent=<uuid>` (T1736) is checked BEFORE
  // `?detached=<sessionId>` (s672; the query survives the Tauri URL join, a `#/detached/` fragment
  // got mangled on WebView2 and stays for backcompat): a subagent window adopts no session.
  // ConfirmHost and the UI-driver bridge mount in EVERY window.
  const route = resolveWindowRoute(window.location.search, hash);
  if (route.kind === "subagent") {
    return (
      <>
        <UiDriverBridge />
        <SubagentWindow parentSessionId={route.parentSessionId} agentId={route.agentId} initialState={route.state} />
      </>
    );
  }
  if (route.kind === "profiler") {
    return (
      <>
        <UiDriverBridge />
        <ProfilerWindow />
      </>
    );
  }
  if (route.kind === "ptydebug") {
    return (
      <>
        <UiDriverBridge />
        <PtyDebugWindow sessionId={route.sessionId} />
      </>
    );
  }
  if (route.kind === "detached") {
    return (
      <>
        <UiDriverBridge />
        <ConfirmHost />
        <DetachedView sessionId={route.sessionId} />
      </>
    );
  }
  return (
    <>
      <UiDriverBridge />
      <ConfirmHost />
      {/* T1827 (MEASURED): the shell mounts at once and `auth_check` runs beside it (~350 ms of
          every start); the modal appears only when it fails. */}
      <MainShell />
      {!authOk && <AuthOnboardingModal onAuthenticated={onAuthenticated} />}
    </>
  );
}

function MainShell() {
  const refreshAgents = useAgentsStore((s) => s.refresh);
  // B406: the tab list only - the whole store (activeTabId, solo, sizes) re-rendered the shell and
  // every pane on each change.
  const tabs = useTabsStore((s) => s.tabs);

  // T302a: extended agents (color/quick_actions/defaults) + claude CLI options.
  const [agentsExt, setAgentsExt] = useState<AgentExtended[]>([]);
  const [cliOptions, setCliOptions] = useState<ClaudeCliOptions | null>(null);
  useEffect(() => {
    void refreshAgents();
    void readAgentExtras().then(setAgentsExt).catch(() => setAgentsExt([]));
    void fetchClaudeCliOptions().then(setCliOptions).catch(() => setCliOptions(null));
  }, [refreshAgents]);

  // B378: the idle /exit of background sessions runs from the main window's start, whatever the
  // sidebar shows (lib/idle-background.ts).
  useEffect(() => startIdleBackgroundExit(), []);
  useEffect(() => startDraftKeeping(), []); // B724 + B810: a previous run's drafts go, queues are kept; main window only
  // B461: a pane whose session was resumed elsewhere lets go when its turn has ended.
  useEffect(() => startPaneYield(), []);
  // B691.3: the profiler's live IPC feed (observes only while the profiler window asks)
  useEffect(() => startIpcFeedResponder(), []);

  // B216: an outside edit of agents-config.yaml shows up when the window gets focus back; the
  // palette's reload and Ctrl+Shift+R (`lc-agents-reloaded`) re-read the extras (colour, actions) too.
  useEffect(() => {
    let last = Date.now();
    let was = useWindowFocusStore.getState().focused;
    const reload = () => {
      last = Date.now();
      void refreshAgents();
      void readAgentExtras(true).then(setAgentsExt).catch(() => {});
    };
    const off = useWindowFocusStore.subscribe((st) => {
      if (shouldReloadOnFocus(was, st.focused, last, Date.now())) reload();
      was = st.focused;
    });
    const onReloaded = () => void readAgentExtras(true).then(setAgentsExt).catch(() => {});
    window.addEventListener("lc-agents-reloaded", onReloaded);
    return () => {
      off();
      window.removeEventListener("lc-agents-reloaded", onReloaded);
    };
  }, [refreshAgents]);

  // s825: window focus for the attention model.
  useEffect(() => {
    let off: (() => void) | undefined;
    void bindWindowFocus().then((u) => { off = u; });
    return () => off?.();
  }, []);
  // B443: a minimized window (WebView2 keeps drawing its page) pauses the animations and per-frame work.
  useEffect(() => startAppHiddenWatch(), []);
  useWindowCloseGuard();
  useFileDrop();
  useSessionBridges();
  useStatusApi();
  // T1843: the automatic release-update check (after start-up, then every 6 h).
  useEffect(() => startAutoCheck(), []);
  // B645: a docked pane idle for 30 min lets its session go (Claude Code's idle stop applies again).
  useEffect(() => startIdleDetach(), []);

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // T1843: the tab Settings opens on.
  const [settingsTab, setSettingsTab] = useState<"updates" | undefined>(undefined);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  // T350: cross-pane search (Ctrl+Shift+F).
  const [searchOpen, setSearchOpen] = useState(false);
  // T328: the ModelPicker overlay (`/model`).
  const [modelPickerTabId, setModelPickerTabId] = useState<string | null>(null);
  useWindowEvent<{ tabId: string }>("lc-open-model-picker", (d) => setModelPickerTabId(d.tabId));
  // s804: `/effort` opens its own overlay here too (a slash command produces UI whatever the pane loaded).
  const [effortPickerTabId, setEffortPickerTabId] = useState<string | null>(null);
  useWindowEvent<{ tabId: string }>("lc-open-effort-picker", (d) => setEffortPickerTabId(d.tabId));
  // s804: the read-only inspector behind /permissions, /hooks, /mcp and /skills.
  const [inspector, setInspector] = useState<{ tabId: string; tab: CcInspectorTab } | null>(null);
  useWindowEvent<{ tabId: string; tab: CcInspectorTab } | undefined>("lc-open-cc-inspector", (d) => {
    if (d?.tabId && d.tab) setInspector({ tabId: d.tabId, tab: d.tab });
  });
  // T1367: permission prompts and AUQ live in the owning pane (PaneShell, DetachedView).

  // T1746: the window width (read on mount and resize) drives the right-pane mode.
  const [windowWidth, setWindowWidth] = useState(() =>
    typeof window === "undefined" ? 0 : window.innerWidth,
  );
  useWindowEvent("resize", () => setWindowWidth(window.innerWidth));
  // B155 (A4): pinned / hidden, auto-unpin below 1200 px, the hover overlay (useSidebarPin).
  const sidebar = useSidebarPin(windowWidth);
  const sidebarCollapsed = !sidebar.pinned;
  const toggleSidebar = sidebar.toggle;

  useGlobalShortcuts({
    overlayOpen:
      paletteOpen ||
      shortcutsOpen ||
      settingsOpen ||
      diagnosticsOpen ||
      searchOpen ||
      modelPickerTabId !== null ||
      effortPickerTabId !== null ||
      inspector !== null,
    togglePalette: () => setPaletteOpen((v) => !v),
    toggleShortcuts: () => setShortcutsOpen((v) => !v),
    toggleSettings: () => setSettingsOpen((v) => !v),
    toggleSearch: () => setSearchOpen((v) => !v),
    toggleSidebar,
  });

  // `cwd` (T1746): the session's own working dir, so a relative path opens from its tree.
  const [openFile, setOpenFile] = useState<{ agentId: string; path: string; cwd?: string | null } | null>(null);

  // T569: skill preview surfaces - the side panel and the popup.
  const [skillPreview, setSkillPreview] = useState<SkillPreviewData | null>(null);
  const [skillPopup, setSkillPopup] = useState<SkillPreviewData | null>(null);
  // T569 #2: chip → side-panel preview (mutually exclusive with the other right panes); ⛶ → popup.
  useWindowEvent<SkillPreviewData | undefined>("lc-open-skill-preview", (detail) => {
    if (!detail) return;
    setOpenFile(null);
    setSkillPreview(detail);
  });
  useWindowEvent<SkillPreviewData | undefined>("lc-open-skill-popup", (detail) => {
    if (detail) setSkillPopup(detail);
  });
  const openFileOrPreview = (file: { agentId: string; path: string; cwd?: string | null }) => {
    // B158: with a pane on screen the preview opens in its panel (Files tab); the drawer is for no pane.
    const st = useTabsStore.getState();
    const pane = st.tabs.find((t) => t.tabId === st.activeTabId && !t.minimized && isSessionTab(t));
    if (pane) {
      useArtifactsStore.getState().previewFile(pane.tabId, { agentId: file.agentId, path: file.path, cwd: previewCwd(file, pane, getSessionCwd(pane.tabId)) });
      return;
    }
    setSkillPreview(null);
    setOpenFile(file);
  };

  // T328: clickable file paths (Markdown) emit lc-open-file-preview.
  useWindowEvent<FilePreviewDetail | undefined>("lc-open-file-preview", (detail) => {
    if (!detail?.path) return;
    const state = useTabsStore.getState();
    // T1808: the pane the link was clicked in (the active tab is the fallback).
    const active = previewTab(detail, state.tabs, state.activeTabId);
    if (!active) {
      console.warn("[lc-open-file-preview] no active tab — ignoring", detail.path);
      return;
    }
    // T1746: the SESSION's cwd (a worktree session's link means that worktree). B158: in THIS pane's
    // panel, not over the window.
    useArtifactsStore.getState().previewFile(active.tabId, { agentId: active.agentId, path: detail.path, cwd: getSessionCwd(active.tabId) });
  });

  // T328: /config opens Settings; T1843: `detail.tab` picks a tab.
  useWindowEvent<{ tab?: string } | null>("lc-open-settings", (detail) => {
    setSettingsTab(detail?.tab === "updates" ? "updates" : undefined);
    setSettingsOpen(true);
  });

  // T328: /plan = Shift+Tab×2 to the session. s825 (MEASURED): through `pty_send_keys` - `writeSession`
  // wraps the payload in a bracketed paste + `\r`, so the keys arrived as TEXT - and with a SESSION
  // id. Two writes with a repaint gap, as a keyboard delivers them.
  useWindowEvent<{ tabId: string } | undefined>("lc-enter-plan-mode", (detail) => {
    if (!detail?.tabId) return;
    const sessionId = useTabsStore.getState().tabs.find((t) => t.tabId === detail.tabId)?.session?.session_id;
    if (!sessionId) {
      console.warn("[lc-enter-plan-mode] no live session for tab", detail.tabId);
      return;
    }
    void (async () => {
      try {
        // \x1b[Z = back-tab; twice = default → accept edits → plan. An automatic write (s836 point 13).
        await ptyAutoWrite(sessionId, "\x1b[Z", "permission-mode-cycle");
        await new Promise((r) => setTimeout(r, 80));
        await ptyAutoWrite(sessionId, "\x1b[Z", "permission-mode-cycle");
      } catch (err) {
        console.warn("[lc-enter-plan-mode] pty_send_keys failed", err);
      }
    })();
  });

  // T328: /resume opens the ResumeModal picker (spawn with --resume).
  // MZ-4 2b: without a tabId (the pane header's chevron, the project's menu) the picker closes no pane.
  const [resumePickerCtx, setResumePickerCtx] = useState<{ agentId: string; tabId?: string } | null>(null);
  useWindowEvent<{ agentId: string; tabId?: string } | undefined>("lc-open-resume-picker", (detail) => {
    if (!detail?.agentId) return;
    setResumePickerCtx({ agentId: detail.agentId, tabId: detail.tabId });
  });

  const { isDark, toggleTheme } = useThemeToggle();

  // T205: with a right pane open, main content + right pane are a resizable split (an overlay pushed
  // the terminal offscreen).
  const hasRightPane = Boolean(openFile) || Boolean(skillPreview);

  // T302a: the grid renders every visible tab. s672: the bottom app bar is the sidebar footer.
  const mainContent = (
    <div className="h-full flex flex-col min-w-0 min-h-0">
      <div className="flex-1 min-h-0 min-w-0" style={{ position: "relative" }}>
        {tabs.length > 0 ? (
          <GridLayout tabs={tabs} agents={agentsExt} cliOptions={cliOptions} />
        ) : (
          <EmptyState agentsExt={agentsExt} />
        )}
      </div>
      <PaneDock sidebarHidden={sidebarCollapsed} />
    </div>
  );

  const sidebarFooter = (
    <AppBar
      onOpenSettings={() => setSettingsOpen(true)}
      onOpenSearch={() => setSearchOpen(true)}
      onToggleTheme={toggleTheme}
      isDark={isDark}
    />
  );
  // B155: the window title counts the sessions that need him.
  useAttentionWindowTitle();
  // B217 stage 3: the taskbar button / Dock tile counts the waiting panes and shows work in progress.
  useTaskbarAttention();
  const isMac = isMacPlatform();

  // T1746: the window's width decides whether the right pane is a column.
  const narrowLayout = rightPaneMode(windowWidth) === "overlay";
  // T1851 / T1878: the sidebar and a column right pane change the grid's width; the drawer slides in,
  // the panes jump (a FLIP made every pane blink).
  useChromeFlip(`${sidebarCollapsed}|${Boolean(hasRightPane) && !narrowLayout}`);

  const rightPaneContent = openFile ? (
    <Suspense fallback={<div className="h-full w-full flex items-center justify-center text-xs" style={{ background: "var(--bg-surface)", color: "var(--fg-muted)", borderLeft: "1px solid var(--border)" }}>Loading editor…</div>}>
      <FileDrawer
        agentId={openFile.agentId}
        subPath={openFile.path}
        cwd={openFile.cwd ?? null}
        onClose={() => setOpenFile(null)}
      />
    </Suspense>
  ) : skillPreview ? (
    <SkillPreviewPanel data={skillPreview} onClose={() => setSkillPreview(null)} />
  ) : null;

  return (
    <div
      className="lc-shell h-full flex flex-col"
      data-sidebar={sidebarCollapsed ? "hidden" : "pinned"}
      data-platform={isMac ? "mac" : "other"}
      style={{ background: "var(--bg-base)", color: "var(--fg-primary)" }}
    >
      {/* B155 (A4): NO top bar. The lights sit in the sidebar's first row with the toggle; with the
          sidebar hidden it floats next to them. The rest is in the sidebar footer. */}
      {skillPopup && <SkillPopupModal data={skillPopup} onClose={() => setSkillPopup(null)} />}
      {/* s839: the debug perf HUD (nothing while closed). */}
      <PerfHud />
      <div className="flex-1 flex relative min-h-0">
      {/* T302a: the collapsible sidebar (Cmd+B); collapsed, it leaves no column (s836 point C). */}
      {!sidebarCollapsed && (
        <AgentSidebar
          onOpenFile={(agentId, path) => openFileOrPreview({ agentId, path })}
          top={<SidebarTopRow isMac={isMac} onToggleSidebar={toggleSidebar} />}
          footer={sidebarFooter}
        />
      )}
      {sidebarCollapsed && (
        <HiddenSidebarCluster
          isMac={isMac}
          onToggleSidebar={toggleSidebar}
          onOpenPalette={() => setPaletteOpen(true)}
          onPeek={sidebar.peekStart}
          onPeekCancel={sidebar.peekCancel}
          peeking={sidebar.peek}
        />
      )}
      {sidebar.peek && (
        <div
          ref={sidebar.peekRef}
          className="lc-sb-peek lc-enter-slide"
          data-testid="sidebar-overlay"
          onPointerEnter={sidebar.overlayEnter}
          onPointerLeave={sidebar.overlayLeave}
        >
          <AgentSidebar
            onOpenFile={(agentId, path) => openFileOrPreview({ agentId, path })}
            top={<SidebarTopRow isMac={isMac} pinned={false} onToggleSidebar={toggleSidebar} />}
            footer={sidebarFooter}
          />
        </div>
      )}
      <div className="flex-1 flex flex-col min-w-0">
        {/* T1856: installed Claude Code differs from the version the TUI parser was tested on. */}
        <CcVersionBanner /><LaunchWarningBanner />
        <LiveProfilingBanner />
        <CrashRecoveredBanner />
        <StallNotice />
        {/* B629: a session not on screen finished or asks while Mizar is in front */}
        <InAppNotices />
        {/* Always PanelGroup -> Panel{main}: switching between a PanelGroup and bare content changed
            the tree and unmounted the grid, which KILLED the session pane. */}
        <PanelGroup
          orientation="horizontal"
          id="claude-launcher:main-split"
          className="flex-1 min-h-0"
        >
          <Panel
            defaultSize={hasRightPane && rightPaneContent ? "62%" : "100%"}
            minSize="35%"
            id="main"
          >
            {mainContent}
          </Panel>
          {hasRightPane && rightPaneContent && !narrowLayout && (
            <>
              <PanelResizeHandle className="lc-right-handle" />
              <Panel defaultSize="38%" minSize="22%" maxSize="65%" id="right" data-flip="right-pane">
                {rightPaneContent}
              </Panel>
            </>
          )}
        </PanelGroup>
        {/* T1746: below the breakpoint the right pane floats over the conversation (a percentage
            split had no floor and both halves scrolled sideways); the Panel above is not rendered. */}
        {hasRightPane && rightPaneContent && narrowLayout && (
          <div
            data-testid="right-pane-overlay"
            // T1851: slides in 16 px from the right edge (180 ms); closing is instant.
            className="lc-enter-slide"
            style={{
              position: "absolute",
              top: 0,
              right: 0,
              bottom: 0,
              width: "min(100%, 560px)",
              zIndex: 40,
              boxShadow: "var(--shadow-side-panel)",
            }}
          >
            {rightPaneContent}
          </div>
        )}
        {/* RecoveryBanner: with no tabs and a snapshot from the previous run, one explicit Restore. */}
      </div>
      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        onOpenFile={(agentId, path) => openFileOrPreview({ agentId, path })}
        onOpenShortcuts={() => setShortcutsOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenDiagnostics={() => setDiagnosticsOpen(true)}
        onToggleTheme={toggleTheme}
      />
      {/* T1761: mounted only while open, each in its own chunk; `fallback={null}` (nothing for one
          frame beats a flash of chrome). */}
      <ReportDialogHost />
      <DefaultPromptDialogHost />
      <SystemPromptEditorHost />
      <Suspense fallback={null}>
        {shortcutsOpen && <ShortcutsHelp open onClose={() => setShortcutsOpen(false)} />}
        {settingsOpen && <SettingsDialog open initialTab={settingsTab} onClose={() => { setSettingsOpen(false); setSettingsTab(undefined); }} />}
        {diagnosticsOpen && <RuntimeDiagnostics open onClose={() => setDiagnosticsOpen(false)} />}
        {searchOpen && <CrossPaneSearch open onClose={() => setSearchOpen(false)} />}
      </Suspense>
      {modelPickerTabId && (() => {
        const tab = tabs.find((t) => t.tabId === modelPickerTabId);
        if (!tab) return null;
        // s825: no stored model = the pane runs Claude Code's own setting ("auto"); the picker prefers
        // the pane's LIVE model.
        return (
          <ModelPicker
            tabId={tab.tabId}
            agentId={tab.agentId}
            label={tab.label}
            currentModel={tab.overrides.model ?? "auto"}
            availableModels={cliOptions?.models}
            workingDir={tab.session?.working_dir ?? null}
            onClose={() => setModelPickerTabId(null)}
          />
        );
      })()}
      {/* s804: says up front when Claude Code is missing (renders nothing when installed). */}
      <ClaudeMissingGate />
      {inspector && (() => {
        const t = tabs.find((x) => x.tabId === inspector.tabId);
        if (!t) return null;
        return (
          <CcInspector
            tab={inspector.tab}
            sessionId={t.session?.session_id ?? null}
            workingDir={t.session?.working_dir ?? null}
            onClose={() => setInspector(null)}
          />
        );
      })()}
      {effortPickerTabId && (() => {
        const tab = tabs.find((t) => t.tabId === effortPickerTabId);
        if (!tab) return null;
        return (
          <EffortPicker
            tabId={tab.tabId}
            overrideEffort={tab.overrides.effort ?? null}
            ccReportedEffort={null}
            workingDir={tab.session?.working_dir ?? null}
            availableLevels={cliOptions?.effortLevels}
            modelId={tab.overrides.model ?? null}
            onClose={() => setEffortPickerTabId(null)}
          />
        );
      })()}
      {/* T1367: AUQ and permission prompts are per pane (PaneShell, DetachedView). */}
      {resumePickerCtx && (
        <ResumeModal
          agentId={resumePickerCtx.agentId}
          triggerTabId={resumePickerCtx.tabId}
          onClose={() => setResumePickerCtx(null)}
        />
      )}
      <PlanModeBanners />
      </div>
      {/* Windows / Linux draw their own caption buttons (no system frame): top-right corner. */}
      {!isMac && <WindowCaptionButtons />}
    </div>
  );
}

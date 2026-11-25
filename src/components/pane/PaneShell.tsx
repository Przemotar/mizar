import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { paneWatched, useCcFocusReport } from "@/lib/cc-focus";
import { useAppHidden } from "@/lib/app-hidden";
import { openSessionTerminal } from "@/lib/open-session-terminal";
import { paneEnterProps } from "@/lib/pane-enter";
import { paneCornerFlags, useShellFlags } from "@/lib/shell-flags";
import { useActivityLineStore } from "@/stores/activityLineStore";
import { REPO_STACK_PX, sameSidePanelModes, sidePanelMode } from "@/lib/narrow-layout";
import { isShortPane } from "@/lib/pane-density";
import { closeTabWithConfirm } from "@/lib/close-guard";
import { crossedQuotaThreshold, isAnnouncedTurnEnd, isNewWorkerReport, loadAttentionSettings, shouldNotify, type AttentionEvent, type AttentionSettings } from "@/lib/attention";
import { createToastFolder } from "@/lib/toast-fold";
import { currentAskText } from "@/lib/ask-text";
import { quietSilences, useQuietRulesStore } from "@/lib/quiet-rules";
import { tabAgentName } from "@/lib/agent-initials";
import { useWorkerReportStore } from "@/stores/workerReportStore";
import { useUsageQuota } from "@/lib/use-usage-quota";
import { attentionSound } from "@/lib/sound-feedback";
import { useWindowFocusStore } from "@/stores/windowFocusStore";
import { ContentWidthColumn } from "./ContentWidthColumn";
import { useSubagentViewStore, subagentViewTarget } from "@/stores/subagentViewStore";
import { PaneHeader } from "./PaneHeader";
import { PaneInput } from "../pane-input/PaneInput";
import { PaneStatusline } from "./PaneStatusline";
import { StreamView } from "../stream-view/StreamView";
import { GRID_TAB_ATTR, usePaneDrag } from "@/lib/use-pane-drag";
import { lastReplyAt, seenAt, setWarmTrack, usePaneSignalStore, useSeenVersionStore, warmTrack } from "@/stores/paneSignalStore";
import { paneSignal } from "@/lib/pane-signal";
import { useSharedNow } from "@/lib/shared-clock";
import { installSeenTracking } from "@/lib/seen-tracking";
import { attentionState } from "@/lib/attention-state";
import { stepWarmTrack, warmAttrs, warmth } from "@/lib/pane-warmth";
import { usePaneWarmthStore } from "@/stores/paneWarmthStore";
import { MOTION_FAST_MS, motionEnabled } from "@/lib/motion";
import { usePresence } from "@/lib/use-presence";
import { useCcStatusStore } from "@/stores/ccStatusStore";
import { useLoginStore } from "@/stores/loginStore";
import { takeBack } from "@/lib/take-back";

import { SidePanelStack } from "./SidePanelStack";
import { ChangesView } from "../changes/ChangesView";
import { ReviewLanded } from "../changes/ReviewLanded";
import { useChangesViewStore } from "@/stores/changesViewStore";
import { ArtifactsPanel } from "./ArtifactsPanel";
import { useArtifactsStore } from "@/stores/artifactsStore";
import { minimizeToDock } from "@/lib/dock-flight";
import { usePaneMoments } from "./use-pane-moments";
import { SpawningOverlay } from "./SpawningOverlay";
import { RecoveryToast, useRecoveryArrival } from "./RecoveryToast";
import { CopiedChip } from "./CopiedChip";
import { CopySwap } from "../ui/CopySwap";
import { useCopied } from "@/lib/use-copied";
import { useTabsStore } from "@/stores/tabsStore";
import type { Tab } from "@/stores/tabsStore";
import type { AgentExtended } from "@/lib/agent-extras";
import type { ClaudeCliOptions } from "@/lib/claude-cli-help";
import { usePaneActivityStore, derivePaneState, asksDecision } from "@/stores/paneActivityStore";
import { owedResultsAt } from "@/lib/session-machine";
import { turnSignal } from "@/components/stream-view/pane-machine";
import { useQueueStore } from "@/stores/queueStore";
import { detachTabToWindow, notifyPaneReady, removeProject, updateProject } from "@/lib/tauri";
import { sendOrReattach } from "@/lib/lost-terminal";
import { removeProjectTitle } from "@/lib/remove-project";
import { open as openFolderDialog } from "@tauri-apps/plugin-dialog";
import { confirmInApp } from "@/stores/confirmStore";
import { useAgentsStore } from "@/stores/agentsStore";
import { useProjectColorResolver } from "@/lib/use-project-color";

// B220: seen is marked in subscriptions, installed once per window before any pane renders.
installSeenTracking();

// T302b session 123: the per-pane bell toggle persists in localStorage.
const BELL_KEY_PREFIX = "claude-launcher:notify-pane:";
function loadBellEnabled(tabId: string): boolean {
  try {
    const v = window.localStorage.getItem(BELL_KEY_PREFIX + tabId);
    return v === null ? true : v === "true";
  } catch {
    return true;
  }
}
function saveBellEnabled(tabId: string, enabled: boolean): void {
  try {
    window.localStorage.setItem(BELL_KEY_PREFIX + tabId, String(enabled));
  } catch {
    // ignore
  }
}

// T1850: ONE folder for the window, so events of several panes inside the fold window become one
// toast ("3 sessions need you") and a quota crossing every pane reports is said once.
const toastFolder = createToastFolder({
  isFocused: () => useWindowFocusStore.getState().focused,
  // B433 review: the card's words as they stand when the toast goes, not only when it opened.
  resolveAsk: currentAskText,
  send: (t) => {
    void notifyPaneReady(t.title, t.body, t.tabId, t.sub, t.project).catch((err) => console.warn("[notify_pane_ready] failed", err));
    void import("@tauri-apps/api/window")
      .then(({ getCurrentWindow, UserAttentionType }) => getCurrentWindow().requestUserAttention(UserAttentionType.Informational))
      .catch(() => { /* outside Tauri */ });
  },
});

// T1368 F6: no auto-restart (a persistent spawn error looped every 1.5 s); RecoveryToast's manual
// Restart stays.

interface Props {
  tab: Tab;
  agent: AgentExtended | undefined;
  cliOptions: ClaudeCliOptions | null;
  isActive: boolean;
  /** s792 solo / zoom: this pane fills the grid; siblings stay mounted, parked off-screen by CSS.
   *  A data-attribute on the pane's own root, never a wrapper (T254: no remount). */
  isSolo?: boolean;
  /** T1828: the pane's place among the visible panes (1-based; layout 3's named areas key on it).
   *  Absent = minimized: mounted, parked off-screen by `[data-minimized]`. */
  slot?: number;
  /** T1807: cells this pane spans so the grid has no empty cell (see `fillSpans`). */
  span?: { rows?: number; cols?: number };
  /** B155: "tl" / "tr" / "tl tr" when the pane holds a top corner: its header makes room for what
   *  floats there (the hidden sidebar's toggle + search, Windows' caption buttons). */
  corner?: string;
  /** B213: the header's empty parts drag the WINDOW (the top row, a pop-out); false = nothing (a pane moves by its grip). */
  dragsWindow?: boolean;
}

/** T302a: the pane: header → body → input → statusline, with an optional side panel stack. */
function PaneShellImpl({ tab, agent, cliOptions, isActive, isSolo = false, slot, span, corner, dragsWindow = true }: Props) {
  const [notifyEnabled, setNotifyEnabledRaw] = useState(() => loadBellEnabled(tab.tabId));
  const setNotifyEnabled = (next: boolean | ((prev: boolean) => boolean)) => {
    setNotifyEnabledRaw((prev) => {
      const value = typeof next === "function" ? next(prev) : next;
      saveBellEnabled(tab.tabId, value);
      return value;
    });
  };
  const closeTab = useTabsStore((s) => s.closeTab);
  const openTab = useTabsStore((s) => s.openTab);
  const sidePanelsCount = tab.sidePanels?.length ?? 0;
  const sidePanelOpen = sidePanelsCount > 0;
  // T350: the recovery toast, shown when the session errors or ends until dismissed or acted on.
  const [recoveryDismissed, setRecoveryDismissed] = useState(false);

  useEffect(() => {
    const sid = tab.session?.session_id;
    if (!sid) return;
    // s698: the transcript-blind detector (StreamView), the slash-command fallback (PaneInput) and
    // the TUI detectors ask for the raw terminal. s837 point 22: that DOCKS a grid tile next to this
    // session in one step; the separate window is the tile's pop-out button (B72).
    const onOpenDebug = (e: Event) => {
      if ((e as CustomEvent<{ sessionId?: string }>).detail?.sessionId !== sid) return;
      useTabsStore.getState().openTerminalTile(sid, tab.label);
    };
    window.addEventListener("lc-open-debug-terminal", onOpenDebug);
    // s835: the raw terminal docks back from its own WINDOW over the Tauri event bus (a DOM event
    // cannot cross webviews).
    let unlistenDock: (() => void) | null = null;
    let dockCancelled = false;
    void import("@tauri-apps/api/event")
      .then(({ listen }) =>
        listen<{ sessionId?: string }>("lc-dock-raw-terminal", (evt) => {
          if (evt.payload?.sessionId !== sid) return;
          // s836 point 11: the dock target is a NEW GRID TILE (one form of docking).
          useTabsStore.getState().openTerminalTile(sid, tab.label);
        }),
      )
      .then((un) => {
        if (dockCancelled) un();
        else unlistenDock = un;
      })
      .catch((err) => console.warn("dock listener failed", err));
    return () => {
      window.removeEventListener("lc-open-debug-terminal", onOpenDebug);
      dockCancelled = true;
      unlistenDock?.();
    };
  }, [tab.session?.session_id, tab.tabId]);
  const showRecoveryToast =
    (tab.status === "error" || tab.status === "ended") && !recoveryDismissed;
  // B236 (F16): while the card says the session failed, Restart / Close pane are its only actions -
  // the input box is hidden (not disabled: a greyed box is one more thing to read and offers nothing).
  // Hiding the card ("Hide") brings the box back, as the pane is then his to look through.
  const failedCardShown = showRecoveryToast && tab.status === "error";
  // B183 (21): a failure he watches happen glides the card in; a pane opened on it does not.
  const recoveryArrives = useRecoveryArrival(showRecoveryToast);

  // T1419 #20: text queued for a session this pane no longer holds, shown and copyable, never
  // dropped (s545 lost-prompt).
  const [orphanedQueue, setOrphanedQueue] = useState<string[]>([]);
  const orphanCopy = useCopied(); // B183 (12): its Copy says "Copied" with the B103 morph

  // T302b: busy / ready / idle from paneActivityStore; re-rendered on every clock tick, as the derivation
  // depends on `now` and the store moves only on stream events.
  const activity = usePaneActivityStore((s) => s.byTab[tab.tabId]);
  // s813: a TUI menu on screen - an auto-send would answer it blindly.
  const menuOpen = usePaneActivityStore((s) => s.menuOpenByTab[tab.tabId] ?? false);
  // B323: ...and one that waits for his answer. A read-only report (/usage, /cost) or, B324, the
  // /plugin (B358 c: and /feedback) screen he opened himself holds the screen (the drain still waits) but is no question:
  // no "question" word, no warmth, no decision sound.
  const asks = usePaneActivityStore((s) => asksDecision(s, tab.tabId));
  // B220: the shared clock (lib/shared-clock), the same tick the left panel's rows and the dock read.
  const now = useSharedNow();
  // A worktree spawn blocks at once; a plain spawn (usually under a second) only after a short grace
  // period, so a restart does not flash. B183 (22): the overlay fades out over 120 ms when it ends,
  // blocking nothing while it fades (Motion Off: gone in one frame).
  const spawnBlocking =
    tab.status === "spawning" &&
    (tab.spawnPhase !== undefined || now - (tab.spawnStartedAt ?? now) > 600);
  const spawnOverlay = usePresence(spawnBlocking, MOTION_FAST_MS);
  // B430: this pane's Changes view is open (the chip, the end-of-turn link).
  const changesOpen = useChangesViewStore((s) => Boolean(s.byTab[tab.tabId]?.open));
  const paneState = derivePaneState(tab.status, activity, now);
  const isReady = paneState === "ready";
  // B88/B89: working vs waiting, how long, and how much prompt cache is left - on this clock.
  const cacheTtl = usePaneSignalStore((s) => s.cacheTtlByTab[tab.tabId]);
  const ccLimitBySession = useCcStatusStore((s) => s.bySession);
  const signedOut = useLoginStore((s) => Boolean(s.signedOutByTab[tab.tabId])); // B517
  const signal = paneSignal(tab.status, activity, asks, now, cacheTtl);
  // B98: seen = active pane of a focused window, or pressed in; a wait that began after that is NEW
  // (the one state allowed to pull the eye). B102: any press or focus inside marks it seen. B220: the
  // marking lives in lib/seen-tracking (store subscriptions + the clock tick), not in this render.
  useSeenVersionStore((s) => s.v[tab.tabId] ?? 0); // B241: re-render on a pick-up
  // B158: re-read this session's artifacts when a turn ends (the ⋯ menu's count grows; nothing opens).
  const artSid = tab.session?.session_id;
  const artWd = tab.session?.working_dir;
  const turnEndedAt = activity?.lastEndTurnTs ?? 0;
  // B317 review S5: a `result` owed by a turn the screen ended moves no end, but its records are in
  const turnEndSeq = activity?.endSeq ?? 0;
  useEffect(() => {
    if (artSid && artWd) void useArtifactsStore.getState().load(artSid, artWd);
  }, [artSid, artWd, turnEndedAt, turnEndSeq]);
  // B155 (A4) / B217: ONE attention state for the header and the pane root, as the sidebar row: a
  // decision = "question · Xm", an unseen finished turn = "your turn · Xm" (both warm, below); a
  // subagent / background command = "subagent m:ss · you can write"; error = a thin red frame.
  const asksAllow = useActivityLineStore((s) => s.byTab[tab.tabId]?.ask?.kind === "allow");
  const attention = attentionState({
    status: tab.status,
    activity,
    menuOpen: asks,
    asksPermission: asksAllow,
    atLimit: Boolean(tab.session && ccLimitBySession[tab.session.session_id]?.usageLimit),
    signedOut,
    seenAt: seenAt(tab.tabId),
    lastReplyAt: lastReplyAt(tab.tabId),
    now,
    ttlMs: cacheTtl,
  });

  // B317 re-check: a turn the screen ended still owes its closing reply and done line; a message
  // drained now would sit above them (A's answer read as the reply to B). `now` ticks, so an owed
  // result that never comes expires here too.
  const resultsOwed = owedResultsAt(activity, now).length;
  // T302b: auto-send a queued prompt when the pane goes busy -> ready, one per turn.
  useEffect(() => {
    if (paneState !== "ready") return;
    if (resultsOwed > 0) return;
    // s813: NEVER drain into a pane showing a TUI menu (the CR would answer it; the resume dialog
    // once became /compact). menuOpen is reactive, so held messages send once it clears.
    if (menuOpen) return;
    const sessionId = tab.session?.session_id;
    if (!sessionId) return;
    // T1419 #20: the queue is keyed by tabId and survives a session restart, so yesterday's line
    // fired into a new TUI (the ghost "C"). Items composed for another session are dropped here and
    // shown, never swallowed.
    const orphaned = useQueueStore.getState().dropForeign(tab.tabId, sessionId);
    if (orphaned.length > 0) {
      setOrphanedQueue((prev) => [...prev, ...orphaned.map((q) => q.text)]);
    }
    const queue = useQueueStore.getState().byTab[tab.tabId] ?? [];
    if (queue.length === 0) return;
    // 200 ms lets the ready badge render first. shift() is INSIDE the timeout, so an item leaves the
    // queue only when sent (s545 lost-prompt).
    const t = window.setTimeout(() => {
      const head = useQueueStore.getState().shift(tab.tabId);
      if (!head) return;
      window.dispatchEvent(
        // s836 point O: the item's own echo id - a redelivery, not a new message.
        new CustomEvent("lc-local-user-msg", {
          detail: {
            sessionId,
            text: head.text,
            msgId: head.echoId ?? head.id,
            // s837 point 25: the bubble shows what he typed, never the attachment path.
            attachmentPaths: head.attachmentPaths ?? [],
          },
        }),
      );
      // E3: a lost terminal re-attaches the pane and the message goes from the new pane's tray.
      sendOrReattach(tab.tabId, sessionId, head, (err) => {
        // s813: on another failed write the words go BACK to the queue head and the failure reaches
        // the SCREEN (the bubble already looks sent).
        console.warn("[auto-send queue] writeSession failed", err);
        useQueueStore.getState().unshift(tab.tabId, head);
        window.dispatchEvent(
          new CustomEvent("lc-system-msg", {
            detail: {
              sessionId,
              // s836 point A: the backend's own words (a booting TUI vs a dead PTY).
              text:
                "⚠ Queued message NOT delivered — it is back in the queue and will retry when the session is ready. " +
                `Reason: ${String(err)} — message: ` +
                `"${head.text.length > 80 ? head.text.slice(0, 80) + "…" : head.text}"`,
            },
          }),
        );
      });
      turnSignal(tab.tabId, { kind: "userInput", now: Date.now() });
    }, 200);
    return () => window.clearTimeout(t);
  }, [paneState, menuOpen, resultsOwed, tab.session?.session_id, tab.tabId]);

  const onManualRestart = () => {
    const overrides = { ...tab.overrides };
    void closeTab(tab.tabId).then(() => openTab(tab.agentId, tab.label, overrides));
  };

  // B417: the session went on elsewhere (his phone took it over): Resume brings it back here, through
  // the same liveness gate as the resume list (lib/take-back.ts).
  const onResumeHere = () => void takeBack(tab, onManualRestart);

  // T1411: a spawn refused because the checkout has a live session (prefix `OCCUPIED:`). Restart
  // would be refused again, so the toast offers an explicit override that names the occupant and its
  // idle time. One-shot: tabsStore drops it from the stored overrides.
  const isOccupiedRefusal =
    tab.status === "error" && (tab.errorMessage ?? "").startsWith("OCCUPIED:");
  const onSpawnAnyway = () => {
    const overrides = { ...tab.overrides, allow_occupied: true };
    void closeTab(tab.tabId).then(() => openTab(tab.agentId, tab.label, overrides));
  };

  // B25: the project's folder is gone (`MISSING_DIR:`): offer to take the project off the list, or
  // point it at the folder it moved to.
  const onRemoveMissingProject = async () => {
    if (!(await confirmInApp("Its folder no longer exists; nothing on disk is touched.", { title: removeProjectTitle(tab.label), danger: true, confirmLabel: "Remove" }))) return;
    try {
      await removeProject(tab.agentId);
      await useAgentsStore.getState().refresh();
      await closeTab(tab.tabId);
    } catch (e) {
      window.alert(e instanceof Error ? e.message : String(e));
    }
  };
  const onPickMissingFolder = async () => {
    const picked = await openFolderDialog({ directory: true, multiple: false, title: `A folder for "${tab.label}"` });
    if (typeof picked !== "string" || !picked) return;
    try {
      await updateProject(tab.agentId, { working_dir: picked });
      await useAgentsStore.getState().refresh();
      const overrides = { ...tab.overrides };
      await closeTab(tab.tabId);
      await openTab(tab.agentId, tab.label, overrides);
    } catch (e) {
      window.alert(e instanceof Error ? e.message : String(e));
    }
  };

  // s825 attention (`lib/attention.ts`), ONE decision for sound + desktop, on two events: a real turn
  // end (`lastEndTurnTs` advances only on a `result`; busy -> ready flickers mid-turn, T604) and a
  // TUI menu opening (the agent is BLOCKED on the operator). The window's focus is considered too.
  const prevEndTurnTs = useRef<number>(activity?.lastEndTurnTs ?? 0);
  const prevMenuOpen = useRef<boolean>(asks);
  const lastDesktopTs = useRef<number>(0);
  const windowFocused = useWindowFocusStore((s) => s.focused);
  // B537: Claude Code hears whether he can see this pane (its recap waits for "blurred")
  const appHidden = useAppHidden();
  const soloTabId = useTabsStore((s) => s.soloTabId);
  useCcFocusReport(
    tab.session?.session_id,
    paneWatched({ windowFocused, appHidden, minimized: Boolean(tab.minimized), soloTabId, tabId: tab.tabId }),
    tab.session?.process_started_at ?? null,
  );
  // B217 (SPEC § 3): warm = something new waits for him. The track (working stretch, the wait, the
  // last arrival) advances on this pane's clock and lives per tab outside React; the result goes on
  // the pane root as data-warm / data-warm-kind / --warm-settle for shell.css.
  const track = stepWarmTrack(warmTrack(tab.tabId), {
    attention,
    active: isActive,
    windowFocused,
    motion: motionEnabled(),
    now,
  });
  // B234: the step is computed from the stored track during render (pure: a render React throws
  // away, or StrictMode's second one, steps from the same point), and stored only once committed.
  useLayoutEffect(() => {
    setWarmTrack(tab.tabId, track);
  });
  const warmNow = warmth({ attention, active: isActive, windowFocused, arrivalAt: track.arrivalAt, arrivalMs: track.arrivalMs, now });
  const warm = warmAttrs(warmNow);
  // B183 batch 1: the landing light, the turn end's cross-fade, the glow's melt on a pick-up
  const moments = usePaneMoments({ tabId: tab.tabId, sessionId: tab.session?.session_id, attnKind: attention.kind, warm: warmNow, active: isActive, windowFocused, now });
  // B220: the arrival CONTINUES across a remount (a move between windows, a re-keyed grid): the CSS
  // animation starts when the element first carries data-warm="arrive", so it gets a negative delay
  // of the time already played - fixed per arrival from the moment this element first saw it
  // (changing it later would shift a running animation). A new arrival starts at ~0.
  const arriveKey = warmNow.phase === "arrive" ? track.arrivalAt : 0;
  const [arriveSeen, setArriveSeen] = useState(() => ({ key: arriveKey, at: now }));
  if (arriveSeen.key !== arriveKey) setArriveSeen({ key: arriveKey, at: now });
  const arriveDelayMs = arriveKey > 0 ? Math.max(0, (arriveSeen.key === arriveKey ? arriveSeen.at : now) - arriveKey) : 0;
  // B217 review: the taskbar / Dock count reads what this pane draws (paneWarmthStore)
  useEffect(() => {
    usePaneWarmthStore.getState().setLevel(tab.tabId, warmNow.level);
  }, [tab.tabId, warmNow.level]);
  useEffect(() => () => usePaneWarmthStore.getState().clear(tab.tabId), [tab.tabId]);
  const [attentionSettings, setAttentionSettings] = useState<AttentionSettings>(() => loadAttentionSettings());
  useEffect(() => {
    const onChange = () => setAttentionSettings(loadAttentionSettings());
    window.addEventListener("lc-attention-settings", onChange);
    return () => window.removeEventListener("lc-attention-settings", onChange);
  }, []);
  const fireAttention = (event: AttentionEvent) => {
    const now = Date.now();
    const policy = shouldNotify({
      event,
      settings: attentionSettings,
      windowFocused,
      paneActive: isActive,
      paneMuted: !notifyEnabled,
      lastDesktopTs: lastDesktopTs.current,
      now,
    });
    // B433: the project's quiet rule stops the toast and the sound; the glow and the row's warmth stay.
    const quiet = quietSilences(useQuietRulesStore.getState().byProject[tab.agentId], event, now);
    const verdict = quiet ? { sound: false, desktop: false } : policy;
    const sessionLabel = tab.sessionTitle ?? tab.label;
    // Instrument: the app-driver audit listens here (audio + toasts are invisible to CDP).
    window.dispatchEvent(new CustomEvent("lc-attention", { detail: { tabId: tab.tabId, event, ...verdict, quiet, windowFocused, paneActive: isActive } }));
      // T1850: one sound per event (set A).
    if (verdict.sound) attentionSound.play(event);
    if (verdict.desktop) {
      lastDesktopTs.current = now;
      // B433: the project names the toast; the card's words ride along unless he turned them off.
      const words = event === "decision" && attentionSettings.toastWords !== false;
      const ask = words ? currentAskText(tab.tabId) : null;
      toastFolder.push({
        tabId: event === "quota" ? null : tab.tabId,
        session: sessionLabel,
        project: tabAgentName(tab),
        projectId: tab.agentId,
        event,
        ask,
        words,
      });
    }
  };
  // T1850: the session stopped with an error. Edge only: a pane already in error at mount is not news.
  const prevStatus = useRef(tab.status);
  useEffect(() => {
    const was = prevStatus.current;
    prevStatus.current = tab.status;
    if (tab.status === "error" && was !== "error") fireAttention("error");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab.status]);
  // T1850: a subagent filed its report; only reports newer than this pane's mount count.
  const mountedAt = useRef(Date.now());
  const workerReportAt = useWorkerReportStore((s) => (tab.session ? s.latestBySession[tab.session.session_id] ?? 0 : 0));
  const prevWorkerReportAt = useRef(0);
  useEffect(() => {
    const isNew = isNewWorkerReport(prevWorkerReportAt.current, workerReportAt, mountedAt.current);
    prevWorkerReportAt.current = Math.max(prevWorkerReportAt.current, workerReportAt);
    if (isNew) fireAttention("worker_done");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workerReportAt]);
  useEffect(() => {
    const endTs = activity?.lastEndTurnTs ?? 0;
    // only a genuine turn completion (B640: not the end a resume wrote for an old history)
    const announce = isAnnouncedTurnEnd(endTs, prevEndTurnTs.current, activity?.resumedEndTs);
    prevEndTurnTs.current = endTs;
    if (!announce) return;
    if (asks) return; // a menu is up: the decision event already spoke for this turn
    fireAttention("turn_done");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activity?.lastEndTurnTs]);
  useEffect(() => {
    const rising = asks && !prevMenuOpen.current;
    prevMenuOpen.current = asks;
    if (rising) fireAttention("decision");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asks]);

  // s829: the third attention event, the 5-hour usage window crossing its warning line, from the
  // launcher's usage-API reader (s835). Edge-triggered (`crossedQuotaThreshold`); an UNKNOWN reading
  // keeps the previous one, so the crossing is still seen when the number returns.
  const usage = useUsageQuota();
  const fiveHourPct = usage?.five_hour_pct ?? null;
  const prevFiveHourPct = useRef<number | null>(null);
  useEffect(() => {
    if (fiveHourPct === null) return; // unknown: keep the last real reading to compare against
    const crossed = crossedQuotaThreshold(prevFiveHourPct.current, fiveHourPct);
    prevFiveHourPct.current = fiveHourPct;
    if (crossed) fireAttention("quota");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fiveHourPct]);

  const onDetach = () => {
    // s668 M7: the Rust command takes (session_id, label). s691 detach = MOVE: on success RELEASE the
    // grid tab; the detached window owns the session.
    if (!tab.session) return;
    void detachTabToWindow(tab.session.session_id, tab.sessionTitle ?? tab.label)
      .then(() => useTabsStore.getState().releaseTab(tab.tabId))
      .catch((err) => {
        console.error("detach failed", err);
      });
  };

  const onClose = () => {
    closeTabWithConfirm(tab.tabId); // T1368 F5: header ✕ is a user entry point
  };

  // B406: stable, so the memoized SidePanelStack is not re-rendered by this shell's clock ticks.
  const onToggleSidePanel = useCallback(() => {
    const addPanel = useTabsStore.getState().addSidePanel;
    const removePanel = useTabsStore.getState().removeSidePanel;
    const current = useTabsStore.getState().tabs.find((t) => t.tabId === tab.tabId);
    const panels = current?.sidePanels ?? [];
    // Toggle Files panel by default — first panel opens Files
    if (panels.length > 0) {
      // Close all open side panels for this tab
      panels.forEach((p) => removePanel(tab.tabId, p.kind));
    } else {
      addPanel(tab.tabId, { kind: "files", order: 0 });
    }
  }, [tab.tabId]);

  const onChipClick = (cmd: string) => {
    // Phase 1: dispatch the chip command directly to the PTY
    if (!tab.session) return;
    const writeSession = (sid: string, payload: string) =>
      import("@/lib/tauri").then((m) => m.writeSession(sid, payload));
    void writeSession(tab.session.session_id, cmd + "\r").catch((err) => {
      console.error("chip command failed", err);
    });
  };

  // T302b session 123: the pane class encodes the 3-state — CSS in styles.css
  // adds a green ring + ping animation when ready, an amber pulse when busy.
  const stateClass = `state-${paneState}`;

  // B224: the grip moves the pane (insert in a gap, swap on a pane; shared with the terminal tile).
  const drag = usePaneDrag(tab.tabId);

  // T1831: in a short pane the composer is one tight line with no hint; measured from the pane's box.
  const paneRef = useRef<HTMLDivElement | null>(null);
  // B616: the pane's height for the warm glow (shell.css, its one reader) - written only while the pane
  // is warm: a custom property on the root restyled the whole pane on every resize of every pane
  const paneH = useRef(0);
  const warmOn = useRef(false);
  const [short, setShort] = useState(false);
  // T1843 H6: the pane's width decides whether the side panel is a column or an overlay.
  const [paneWidth, setPaneWidth] = useState(0);
  useEffect(() => {
    const el = paneRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const h = entries[0]?.contentRect.height ?? el.clientHeight;
      setShort(isShortPane(h));
      paneH.current = Math.round(h);
      if (warmOn.current) el.style.setProperty("--lc-pane-h", `${paneH.current}px`);
      // B395: only a width that changes the side panel's mode re-renders the pane (a window maximize
      // re-rendered all four panes, synchronously, inside the resize's observer callbacks).
      const w = entries[0]?.contentRect.width ?? el.clientWidth;
      setPaneWidth((prev) => (sameSidePanelModes(prev, w) ? prev : w));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // B616: the shell's CSS learns that a pane sits in the top-right corner (and is the active one there)
  useShellFlags(paneRef, ...paneCornerFlags(corner, isActive));

  // B616: a pane turning warm takes its current height (the glow reads it); a cold one holds none
  const warmAttr = moments.melt ? "leave" : warm["data-warm"];
  useEffect(() => {
    warmOn.current = warmAttr !== undefined;
    const el = paneRef.current;
    if (!el) return;
    if (warmOn.current) el.style.setProperty("--lc-pane-h", `${paneH.current || el.clientHeight}px`);
    else el.style.removeProperty("--lc-pane-h");
  }, [warmAttr]);

  // T1770 F16: is this pane showing a subagent's transcript instead of its session?
  const subagentViewing = useSubagentViewStore((s) =>
    subagentViewTarget(s, tab.session?.session_id),
  );

  // B133 / B183 (1): the pane that just arrived, or that focus jumped to, gets the landing light
  // (use-pane-moments clears the mark after it).
  const arrived = moments.land !== undefined;
  // B188: the project's colour on the whole pane (the header already had it), so the pane's own
  // controls can carry its identity
  const projectColor = useProjectColorResolver();
  return (
    <div
      className={`lc-pane ${stateClass} ${isActive ? "active" : ""} ${isReady ? "ready-state" : ""} ${arrived ? "lc-pane-arrived" : ""}`}
      ref={paneRef}
      data-short={short ? "1" : undefined}
      data-solo={isSolo ? "1" : undefined}
      data-slot={slot}
      data-corner={corner}
      data-span-rows={span?.rows}
      data-span-cols={span?.cols}
      data-minimized={tab.minimized ? "1" : undefined}
      data-pane-tab={tab.tabId}
      {...{ [GRID_TAB_ATTR]: tab.tabId }}
      // B155 (A4): the frame's attention state (shell.css): needs-you (amber), error (red), else none.
      data-attn={attention.kind}
      data-attn-why={attention.why}
      // B217: the warm layer (absent = plain): "arrive" | "settled", "question" | "your-turn".
      // B183 (3): "leave" = melting after a pick-up (240 ms), drawn with the warmth it had
      data-warm={warmAttr}
      data-warm-kind={moments.melt ? moments.melt.kind : warm["data-warm-kind"]}
      // B183 (2): the working loops fade out (180 ms) after a turn ends; (1) the landing light's face
      data-attn-end={moments.attnEnd ? "1" : undefined}
      data-land={moments.land}
      // B59: a report (Ctrl+Alt+R, the flag) is about the pane he last pressed in; B575: a press or
      // keyboard focus inside the pane also makes it the active one (the ring follows him).
      {...paneEnterProps(tab.tabId)}
      // B27: the grid places the pane by its slot; the DOM order never changes (GridLayout).
      style={{
        ...(slot ? { order: slot } : {}),
        ["--agent-color" as string]: projectColor(tab.agentId),
        ...warm.style,
        ...(moments.melt ? { ["--warm-settle" as string]: String(moments.melt.settle) } : {}),
        ...(arriveDelayMs > 0 ? { ["--warm-arrive-delay" as string]: `-${arriveDelayMs}ms` } : {}),
      }}
    >
      {/* T1419 #20: prompts queued for a session this pane no longer holds: shown, not sent, not
          binned; he decides. */}
      {orphanedQueue.length > 0 && (
        <div className="lc-orphaned-queue" role="status">
          <span className="lc-orphaned-queue__title">
            {orphanedQueue.length === 1
              ? "1 queued message was not sent"
              : `${orphanedQueue.length} queued messages were not sent`}{" "}
            — you wrote them to the PREVIOUS session in this pane:
          </span>
          {orphanedQueue.map((text, i) => (
            <code key={i} className="lc-orphaned-queue__text">
              {text}
            </code>
          ))}
          <button
            type="button"
            className="lc-orphaned-queue__btn"
            onClick={() => {
              void navigator.clipboard
                .writeText(orphanedQueue.join("\n"))
                .then(orphanCopy.flash)
                .catch((err) => console.warn("[orphaned-queue] copy failed", err));
            }}
          >
            <CopySwap copied={orphanCopy.copied} swapClass={orphanCopy.swapClass} />
          </button>
          <button
            type="button"
            className="lc-orphaned-queue__btn"
            onClick={() => setOrphanedQueue([])}
          >
            Discard
          </button>
        </div>
      )}
      <PaneHeader
        dragsWindow={dragsWindow}
        tab={tab}
        agent={agent}
        cliOptions={cliOptions}
        signal={signal}
        attention={attention}
        notifyEnabled={notifyEnabled}
        onDetach={onDetach}
        onClose={onClose}
        isSolo={isSolo}
        onToggleSolo={() => useTabsStore.getState().toggleSolo(tab.tabId)}
        onMinimize={() => minimizeToDock(tab.tabId)}
        onToggleNotify={() => setNotifyEnabled((v) => !v)}
        // B124: the terminal opens in its own window; that window's dock button puts it in the grid.
        onDockRawTerminal={
          tab.session
            ? () => void openSessionTerminal(tab.session!.session_id).catch((e) => console.warn("open terminal window failed", e))
            : undefined
        }
        onChipClick={onChipClick}
        // B224: no grip where the pane cannot move (solo, a pop-out window: no slot)
        gripProps={slot && !isSolo ? drag.gripProps : undefined}
      />
      {/* T1808: file links inside read which pane they live in from this attribute. */}
      <div className="lc-pane-split" data-tab-id={tab.tabId}>
        {/* s804: `position: relative` so the spawn blocker covers the transcript AND the input row
            (the box that would swallow a too-early prompt). */}
        <div className="lc-pane-main" style={{ position: "relative" }}>
          {spawnOverlay.present && (
            <SpawningOverlay
              phase={tab.spawnPhase}
              startedAt={tab.spawnStartedAt}
              now={now}
              leaving={spawnOverlay.leaving ? (tab.status === "ready" ? "ready" : "failed") : undefined}
            />
          )}
          {/* T1783: the stream is OUTSIDE the centred column, so its scrollbar sits at the pane's edge;
              the cap is inside it (StreamView's ContentWidthBlock). */}
          {/* B430: the Changes view takes the pane body; the stream stays mounted (hidden), so its
              scroll position is where he left it when he comes back. */}
          <div className="lc-pane-body" style={{ position: "relative" }} data-changes-open={changesOpen ? "1" : undefined}>
            {/* T617: the custom UI for all transports; for PTY, StreamView's hidden xterm reads the
                live status, content stays transcript-driven. */}
            <StreamView tab={tab} isActive={isActive} />
            {/* B183 (12): a copy from the palette or a menu confirms here (lib/copied-chip.ts). */}
            <CopiedChip sessionId={tab.session?.session_id} isActive={isActive} />
            {changesOpen && tab.session && <ChangesView tab={tab} />}
          </div>
          {/* T1770 F3: from here down (menus, composer, status bar) one centred column aligned with
              the conversation; the pane header stays full width. */}
          <ContentWidthColumn>
          {/* T1751: OUTSIDE `lc-pane-body`, so the banner takes its own strip instead of covering text. */}
          {showRecoveryToast && (
            <RecoveryToast
              status={tab.status}
              endedOutside={tab.status === "ended" && tab.endedOutside === true}
              endedWhere={tab.endedWhere}
              endedResumable={tab.status === "ended" && tab.endedResumable === true}
              onResume={onResumeHere}
              errorMessage={tab.errorMessage}
              occupied={isOccupiedRefusal}
              onSpawnAnyway={onSpawnAnyway}
              onRemoveProject={onRemoveMissingProject}
              onPickFolder={onPickMissingFolder}
              onRestart={onManualRestart}
              onClose={onClose}
              onDismiss={() => setRecoveryDismissed(true)}
              enter={recoveryArrives}
            />
          )}
          {/* T1770 F16 / T1844: over a subagent's transcript the composer SAYS where a message goes.
              B13 (2.1.284): it goes straight to the subagent through CC's own view of it
              (lib/subagent-direct.ts); relaying through the main session is the fallback. */}
          {subagentViewing && (
            <div
              data-testid="composer-subagent-relay-note"
              style={{
                padding: "6px 12px",
                borderTop: "1px solid var(--border)",
                color: "var(--fg-muted)",
                fontSize: 12,
                flex: "0 0 auto",
              }}
            >
              Sent from here goes straight to this subagent. If Claude Code's screen does not allow it, the main session relays it.
            </div>
          )}
          {/* B430 stage 3: after "Send N comments", the quiet line saying the review is in the box. */}
          {!failedCardShown && tab.session && <ReviewLanded tabId={tab.tabId} />}
          {!failedCardShown && <PaneInput tab={tab} relayTo={subagentViewing} />}
          <PaneStatusline tab={tab} cliOptions={cliOptions} />
          </ContentWidthColumn>
        </div>
        <SidePanelStack
          tab={tab}
          open={sidePanelOpen}
          overlay={
            sidePanelMode(
              paneWidth,
              tab.sidePanels?.some((p) => p.kind === "repo" || p.kind === "diff") ? REPO_STACK_PX : undefined,
            ) === "overlay"
          }
          onDismiss={onToggleSidePanel}
        />
        {/* B158: the session's artifacts, files and plan (placement by CSS), or over the grid (⤢). */}
        <ArtifactsPanel tab={tab} />
      </div>
    </div>
  );
}

// B406: a pane re-renders only when something it shows changed. The grid builds `span` fresh each
// render, so it is compared by value; `agent` is the same object while the agents list is; the rest
// are primitives or store objects replaced only on a change.
export const PaneShell = memo(PaneShellImpl, (a, b) =>
  a.tab === b.tab &&
  a.agent === b.agent &&
  a.cliOptions === b.cliOptions &&
  a.isActive === b.isActive &&
  a.isSolo === b.isSolo &&
  a.slot === b.slot &&
  a.corner === b.corner &&
  a.dragsWindow === b.dragsWindow &&
  a.span?.rows === b.span?.rows &&
  a.span?.cols === b.span?.cols,
);

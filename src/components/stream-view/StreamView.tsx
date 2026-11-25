// T320: the pane's conversation. Listens to `claude-stream:<uuid>`, parses stream-json NDJSON and
// renders the messages with React; tool widgets dispatch via ToolWidget.tsx.

import { registerPaneTurn, turnSignal, endedBy, shownStatus } from "./pane-machine";
import { useSessionFactsStore } from "@/stores/sessionFactsStore";
import { ArrowDown } from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Lightbulb } from "lucide-react";
import type { Tab } from "@/stores/tabsStore";
import type { StreamJsonEvent } from "@/lib/stream-json";
import type { RenderedMessage } from "@/lib/claude-session";
import { ClaudeBanner, type SessionInitInfo } from "./ClaudeBanner";
import { appendSystemMessage, type StreamEventContext, type TurnState } from "./event-context";
import { handleStreamEvent } from "./handle-stream-event";
import { HistoryControls } from "./HistoryControls";
import { TuiComposerBanner } from "./TuiComposerBanner";
import { useResumeHistory } from "./use-resume-history";
import { transcriptScroll, type AwayState } from "@/components/claude/messages/transcript-scroll";
import { usePaneDiagnostics } from "./use-pane-diagnostics";
import { useStreamListeners } from "./use-stream-listeners";
import { useTurnWatchdog } from "./use-turn-watchdog";
import { useFullScreenView } from "./use-fullscreen-view";
import { useStartupCardSeen } from "./use-startup-card-seen";
import { spinnerArmsTurn, withoutCardPromiseNotes } from "@/lib/slash-fullscreen";
import { useStrandedSend } from "./use-stranded-send";
import { buildTuiCards, useAuqHoldRelease } from "./TuiCards";
import { assistantTextSinceLastPrompt } from "@/lib/pending-text-shown";
import { useTuiScreenState } from "./use-tui-screen-state";
import { renderTurnFooter } from "./TurnFooter";
import { usePaneFacts } from "./use-pane-facts";
import { useLiveReply } from "./use-live-reply";
import { ConversationExportButton } from "@/components/session/ConversationExportButton";
import { Messages } from "../claude/Messages";
import { PtyLiveStatus } from "../terminal/PtyLiveStatus";
import { CC_NOTICE_PREFIX } from "./handle-system-event";
import { TaskChecklist } from "@/components/claude/TaskChecklist";
import { SubagentStrip } from "@/components/claude/SubagentStrip";
import { BackgroundCommandsChip } from "@/components/claude/BackgroundCommandsChip";
import { createPortal } from "react-dom";
import { visibleSelectionText } from "@/lib/visible-selection";
import { selectionPlainText, visibleSelectionHtml } from "@/lib/selection-text";
import type { PtyStatus } from "@/lib/pty-activity";
import { mergeStatusFrame, shellCommandsOfTurn, withoutFinishedCommand } from "@/lib/pty-activity";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import { compactPending } from "@/lib/compact-card";
import { useAgentsStore } from "@/stores/agentsStore";
import { readResumeTranscript } from "@/lib/tauri";
import { ptyAutoWrite } from "@/lib/pty-auto-write";
import { useCcStatus } from "@/stores/ccStatusStore";
import { AUTO_CONTINUE_CANCEL } from "@/lib/quiet-resume";
import { UsageLimitNotice } from "@/components/app/UsageLimitNotice";
import { ContentWidthBlock } from "../pane/ContentWidthColumn";
import { transcriptToRenderedMessages } from "@/lib/message-reducers";
import { ptySendKeys } from "@/lib/tauri";
import type { CcQueueScreen } from "@/lib/pty-queue";
import {
  conversationMessages,
  ledgerHas,
  ledgerRemove,
  messageText,
  releaseQueued,
  strandedNeedsEnter,
  strandedQueuedIndex,
} from "@/lib/mid-turn-queue";
import { STRANDED_ENTER_WAIT_MS } from "@/lib/stranded-send";
import { withoutNotReadyNotice } from "@/lib/startup-notice";
import { useComposerStore } from "@/stores/composerStore";
import { useMessageDeliveryStore } from "@/stores/messageDeliveryStore";
import { MidTurnTray } from "./MidTurnTray";
import { RecapAwayCard } from "./RecapAwayCard";
import { latestOpenRecap } from "@/lib/recap";
import { SessionSurveyRow } from "./SessionSurveyRow";
import type { SessionSurvey } from "@/lib/pty-survey";
import type { FeedbackTuiScreen } from "@/lib/pty-feedback-tui";
import { useInterruptRestore } from "./use-interrupt-restore";
import { useEscConfirmStore } from "@/lib/esc-confirm";
import { useCcTray } from "./use-cc-tray";
import { useChangesSummary } from "../changes/ChangesChip";
import { useLoginStore } from "@/stores/loginStore";
import type { StopHookOutput, TurnHooks } from "@/lib/turn-hooks";
import { PendingApprovalContext, pendingWriteFile, permissionCardText } from "../conversation/pending-approval";
import { BackgroundOutcomesContext, useBackgroundOutcomes } from "../conversation/background-outcomes";

interface Props {
  tab: Tab;
  /** T630: the focused pane? Background panes (false) collapse intermediate prose and compact Skill
   *  chips. Default true. */
  isActive?: boolean;
}

function StreamViewImpl({ tab, isActive = true }: Props) {
  const [messages, setMessages] = useState<RenderedMessage[]>([]);
  // s698 T1415: PTY activity flows but ZERO transcript messages render (CC under the launcher PTY did
  // not write its transcript). A turn in progress with an EMPTY list for 12 s = transcript-blind: a
  // banner, and the raw terminal mirror opens so the reply is seen.
  const [transcriptBlind, setTranscriptBlind] = useState(false);
  // T350: resume with a transcript replay - a resumed claude does not stream its history, so the
  // JSONL transcript is fetched and prepended.
  const resumeUuid = tab.overrides.resume_uuid;
  const agent = useAgentsStore((s) => s.agents.find((a) => a.id === tab.agentId));
  // s387: a worktree session's jsonl is in the WORKTREE's project dir (the resume spawn runs there),
  // so the replay reads the same dir; the agent's working_dir gave an empty pane.
  const transcriptDir = tab.overrides.working_dir_override ?? agent?.working_dir;
  // T569: bumped after the resume-transcript load, so the pane opens at its latest message.
  const [resumeScrollKey, setResumeScrollKey] = useState(0);
  const {
    olderHistoricRef,
    resumeHistoryLoadedRef,
    olderCount,
    parseCapped,
    loadingFull,
    resumeLoading,
    showOlderHistoric,
    loadFullHistory,
    cutFull,
    restoredReports,
    restoredClosedDispatches,
    restoredEffort,
    restoredAgents,
  } = useResumeHistory({
    tab,
    resumeUuid,
    transcriptDir,
    messages,
    setMessages,
    appendSystemMsg,
    setResumeScrollKey,
  });
  // T320: the synthetic TUI banner's data, from the system.init event.
  const [initInfo, setInitInfo] = useState<SessionInitInfo | null>(null);
  // B100: the session's model, for a subagent whose dispatch named none (it runs on this one).
  const factsModel = useSessionFactsStore((s) => s.byTab[tab.tabId]?.model ?? null);
  const paneModelForStrip = tab.session?.model ?? initInfo?.model ?? factsModel ?? undefined;
  // T320: the CLAUDE.md size, for the warning.
  const [claudeMdSize, setClaudeMdSize] = useState<number | null>(null);
  // T328: the turn lifecycle for the spinner row.
  const [turnState, setTurnState] = useState<TurnState>({
    inProgress: false, startedAt: null, lastUsage: null,
  });
  // T603: spinner phase (working=amber / thinking=gold), driven by stream deltas.
  const [spinnerPhase, setSpinnerPhase] = useState<"thinking" | "working">("working");
  // T607: the stuck-turn banner (the watchdog's clock is the pane machine's lastStreamAt).
  const [stuckTurn, setStuckTurn] = useState(false);
  // T611: the live PTY activity (CC's spinner status) between batched transcript flushes.
  const [ptyActivity, setPtyActivity] = useState<PtyStatus | null>(null);
  const { liveReply, setLiveReply, onScreenReply, showLiveReply } = useLiveReply({ messages, turnState });
  /** B125: Claude Code's one-key session rating while it is on screen. */
  const [survey, setSurvey] = useState<SessionSurvey | null>(null);
  // B135: background jobs still running - a finished turn with any of them is not his turn.
  const [bgCommandsRunning, setBgCommandsRunning] = useState(0);
  const [subagentsRunning, setSubagentsRunning] = useState(0);
  useEffect(() => {
    usePaneActivityStore.getState().setBackgroundRunning(tab.tabId, bgCommandsRunning + subagentsRunning, subagentsRunning);
  }, [tab.tabId, bgCommandsRunning, subagentsRunning]);

  /** s839: the id of the post-compact card being filled in, or null. */
  const compactCardIdRef = useRef<string | null>(null);
  /** B526: the turn's end hooks waiting for its done line. */
  const turnHooksRef = useRef<{ outputs: StopHookOutput[]; hooks: TurnHooks | null }>({ outputs: [], hooks: null });
  const {
    auq,
    ptyMenu,
    pluginTui: rawPluginTui,
    setPluginTui,
    usageTui,
    setUsageTui,
    feedbackTui,
    setFeedbackTui,
    dispatchAuq,
    screenMenuRef,
    auqDrivingRef,
    auqDriving,
    setAuqDriving,
    auqNotice,
    setAuqNotice,
    auqSlot,
    tuiComposer,
    setTuiComposer,
    handleComposer,
  } = useTuiScreenState({ tab });
  // B117: the `/feedback` card takes the plugin card's place in every slot (one CC-owned screen at a time).
  const pluginTui = rawPluginTui ?? feedbackTui;

  // T1875: CC's own mid-turn queue. Waiting bubbles live in the tray above the composer; the screen
  // says whether CC has drawn its queue.
  const [ccQueueScreen, setCcQueueScreen] = useState<CcQueueScreen | null>(null);
  // B250 M1: the "not started after 30 s" notice stays out while a start-up card answers it;
  // B313: and once that card was answered or Claude Code answered.
  const startupCardSeen = useStartupCardSeen(tab.session?.session_id, messages, ptyMenu);
  // B573 (d) review: memoised - a dequeued bubble makes `conversationMessages` a new array each call.
  const conversationOnly = useMemo(() => conversationMessages(messages), [messages]);
  const conversation = withoutNotReadyNotice(conversationOnly, ptyMenu, startupCardSeen);
  // B430: the Changes chip's live count, from the file tools' calls this pane already parsed.
  useChangesSummary(tab.tabId, messages, tab.session?.working_dir);
  const containerRef = useRef<HTMLDivElement>(null);
  // T1875 / B147 / B399: Claude Code's mid-turn queue in the tray (use-cc-tray.ts)
  const { ccQueued, ccSendNow, ccEdit, ccRemove } = useCcTray({ tabId: tab.tabId, sessionId: tab.session?.session_id, messages, setMessages, tuiComposer, ccQueueScreen, containerRef });
  // B573 (h): Claude Code's live row naming a command whose row is already finished is not drawn.
  const turnCmds = useMemo(() => shellCommandsOfTurn(messages), [messages]);
  // B581: a backgrounded subagent's row stops reading "in background" when its notification lands.
  const backgroundOutcomes = useBackgroundOutcomes(messages);
  const liveActivity = useMemo(() => withoutFinishedCommand(ptyActivity, turnCmds), [ptyActivity, turnCmds]);

  const [captureToast, setCaptureToast] = useState<string | null>(null);
  // The turn's read surface for the event handlers (a useState value would be captured in the
  // closure, s117). Only the pane's turn owner writes them (pane-machine.ts, B410 stage 2).
  const turnInProgressRef = useRef(false);
  const turnStartedAtRef = useRef<number | null>(null);
  /** B573 (g): the screen-only notices this pane already showed - each once. */
  const shownNoticesRef = useRef<Set<string>>(new Set());
  // T1811: the Esc handler reads this at keypress time (see lib/interrupt-target.ts).
  const isActiveRef = useRef(isActive);
  isActiveRef.current = isActive;
  // Registered before the listeners' effect, so the machine applies their first signal here.
  useEffect(
    () => registerPaneTurn(tab.tabId, { turnInProgressRef, turnStartedAtRef, setTurnState, setSpinnerPhase, setStuckTurn, setPtyActivity, dispatchAuq }),
    [tab.tabId, dispatchAuq],
  );
  const unsentInInput = useStrandedSend({ tab, tuiComposer, setStuckTurn });
  // T1875: the turn is over and a tray message still sits in CC's input line - it did not go in; it
  // leaves the tray for the T1855 unsent card. B147: mid-turn too, a send CC never queued gets ONE
  // more Enter (T1855); still there after STRANDED_ENTER_WAIT_MS, it leaves the same way. A 1 s tick
  // re-reads while a turn runs with something in the tray.
  const [strandTick, setStrandTick] = useState(0);
  const trayHasQueued = ccQueued.length > 0;
  useEffect(() => {
    // B600: after the turn too - the Enter sent then is judged STRANDED_ENTER_WAIT_MS later.
    if (!trayHasQueued) return;
    const t = window.setInterval(() => setStrandTick((n) => n + 1), 1000);
    return () => window.clearInterval(t);
  }, [trayHasQueued]);
  const midTurnEnterAtRef = useRef<Map<string, number>>(new Map());
  useEffect(() => {
    const sid = tab.session?.session_id;
    const now = Date.now();
    const idx = strandedQueuedIndex(
      messages,
      tuiComposer,
      turnState.inProgress,
      sid ? { enqueued: (text) => ledgerHas(sid, text), now } : undefined,
    );
    if (idx < 0) return;
    const bubble = messages[idx]!;
    // B600: a send whose Enter was lost as the turn ended (Claude Code never queued it) gets the
    // same ONE Enter once the turn is over; only words Claude Code had queued and handed back stay
    // unsent at once (his Esc must not be undone by an Enter).
    if (sid && strandedNeedsEnter(turnState.inProgress, ledgerHas(sid, messageText(bubble)))) {
      const enterAt = midTurnEnterAtRef.current.get(bubble.id);
      if (enterAt === undefined) {
        midTurnEnterAtRef.current.set(bubble.id, now);
        void ptyAutoWrite(sid, "\r", "stranded-enter").catch((err) => console.warn("[stranded-enter] failed", err));
        return;
      }
      if (now - enterAt < STRANDED_ENTER_WAIT_MS) return;
    }
    if (sid) ledgerRemove(sid, messageText(bubble));
    useMessageDeliveryStore.getState().markUnsent(bubble.id, { afterQueue: true });
    setMessages((prev) => releaseQueued(prev, prev.indexOf(bubble), false));
  }, [messages, tuiComposer, turnState.inProgress, tab.session?.session_id, strandTick]);
  const partialBuffer = useRef<Map<string, string>>(new Map());
  // T569: after a Skill tool_result ("Launching skill: X") the NEXT user-text event is the injected
  // SKILL.md body; it attaches to the Skill widget instead of rendering inline.
  const pendingSkillBodyRef = useRef<string | null>(null);
  // T524: the scroll container as state (not just a ref), so Messages gets the element once it mounts.
  const [scrollContainerEl, setScrollContainerEl] = useState<HTMLDivElement | null>(null);
  // B527: Claude Code's latest recap, while nothing came after it (a scan back to the last turn).
  // B537: Claude Code writes one only after he was away (the pane reports his focus, cc-focus.ts).
  const openRecap = latestOpenRecap(messages);
  const sessionId = tab.session?.session_id;
  // B250 B7 / B8: a full-screen slash view the composer sent - opening (no card yet) or open.
  const { fullScreenView, fullScreenViewRef } = useFullScreenView({
    sessionId,
    cardUp: Boolean(pluginTui || usageTui),
    containerRef,
    isActiveRef,
  });
  // B315: the "opens as a card here in a moment" note is taken back once that card is up.
  const fullScreenOpen = fullScreenView?.phase === "open";
  useEffect(() => {
    if (fullScreenOpen) setMessages(withoutCardPromiseNotes);
  }, [fullScreenOpen, setMessages]);
  // B215: an Esc before any reply rewinds the turn into Claude Code's input line; the text comes back
  // to the launcher's box and that line is emptied.
  useInterruptRestore({
    tabId: tab.tabId,
    sessionId,
    messages,
    setMessages,
    appendSystemMsg,
    setPtyActivity,
    setStuckTurn,
  });
  // B125: the render gate's seam (E2E only, like `lc-probe-live-reply`): no PTY in Chromium.
  useEffect(() => {
    const onProbe = (e: Event) => {
      const d = (e as CustomEvent<{ sessionId: string; survey: SessionSurvey | null }>).detail;
      if (!d || d.sessionId !== sessionId) return;
      if ((window as unknown as { __LC_E2E__?: boolean }).__LC_E2E__ !== true) return;
      setSurvey(d.survey);
    };
    // B117: the same seam for the `/feedback` card's screens.
    const onProbeFeedback = (e: Event) => {
      const d = (e as CustomEvent<{ sessionId: string; screen: FeedbackTuiScreen | null }>).detail;
      if (!d || d.sessionId !== sessionId) return;
      if ((window as unknown as { __LC_E2E__?: boolean }).__LC_E2E__ !== true) return;
      setFeedbackTui(d.screen);
    };
    window.addEventListener("lc-probe-survey", onProbe);
    window.addEventListener("lc-probe-feedback-tui", onProbeFeedback);
    return () => {
      window.removeEventListener("lc-probe-survey", onProbe);
      window.removeEventListener("lc-probe-feedback-tui", onProbeFeedback);
    };
  }, [sessionId, setFeedbackTui]);
  // s792: CC's own statusline already knows the running model; the banner reads the same.

  // T1769 point 8: "away from the end" and the End button come from the transcript scroll's owner
  const [{ away: awayFromEnd, live: awayLive, newWhileAway }, setAway] = useState<AwayState>({ away: false, live: false, newWhileAway: 0 });
  const scrollToEnd = useCallback(() => scrollContainerEl && transcriptScroll(scrollContainerEl).jumpToEnd(), [scrollContainerEl]);

  usePaneDiagnostics({ tab, turnState, messages, sessionId, setTranscriptBlind, setCaptureToast, setClaudeMdSize });

  useStreamListeners({
    tab,
    sessionId,
    handleEvent,
    appendSystemMsg,
    setMessages,
    setStuckTurn,
    setPtyActivity,
    setLiveReply,
    olderHistoricRef,
    resumeHistoryLoadedRef,
    partialBuffer,
    turnInProgressRef,
    isActiveRef,
    containerRef,
  });

  // B228: a card on screen or background work running explains a quiet stream (the watchdog skips it)
  const quietExpectedRef = useRef(false);
  useEffect(() => {
    quietExpectedRef.current = Boolean(ptyMenu || pluginTui || usageTui) || bgCommandsRunning + subagentsRunning > 0;
  }, [ptyMenu, pluginTui, usageTui, bgCommandsRunning, subagentsRunning]);
  // B491 review (2): a card or a full-screen view holds the screen - the wait's screen check says nothing then
  const screenHeldRef = useRef(false);
  useEffect(() => {
    screenHeldRef.current = Boolean(ptyMenu || pluginTui || usageTui || fullScreenView);
  }, [ptyMenu, pluginTui, usageTui, fullScreenView]);
  useTurnWatchdog({
    tab,
    sessionId,
    appendSystemMsg,
    setStuckTurn,
    setPtyActivity,
    turnInProgressRef,
    quietExpectedRef,
    screenHeldRef,
  });

  // B573 (g): a new session, or /clear emptying the view, may show a screen notice again
  useEffect(() => {
    shownNoticesRef.current = new Set();
    const onClearView = (e: Event) => {
      if ((e as CustomEvent<{ sessionId: string }>).detail?.sessionId === sessionId) shownNoticesRef.current = new Set();
    };
    window.addEventListener("lc-clear-view", onClearView);
    return () => window.removeEventListener("lc-clear-view", onClearView);
  }, [sessionId]);

  function appendSystemMsg(text: string, title?: string) {
    appendSystemMessage(setMessages, text, title);
  }

  // T1825: the reducer is stream-view/handle-stream-event.ts. The context is rebuilt every render, so
  // a listener sees the values of the render that bound it.
  const eventCtx: StreamEventContext = {
    tab,
    sessionId,
    setMessages,
    setInitInfo,
    setTurnState,
    setSpinnerPhase,
    setPtyActivity,
    setStuckTurn,
    dispatchAuq,
    appendSystemMsg,
    partialBuffer,
    pendingSkillBodyRef,
    compactCardIdRef,
    turnStartedAtRef,
    turnHooksRef,
  };
  function handleEvent(evt: StreamJsonEvent) {
    handleStreamEvent(eventCtx, evt);
  }

  // T524: no auto-scroll here; Virtuoso's followOutput="smooth" does it in Messages (a direct
  // scrollTop write fought it).

  // s842 obs 24: a copy returns what is ON SCREEN. Collapsed sections keep their text in the DOM
  // (`0fr` + `overflow:hidden`), and `Selection.toString()` walks text nodes, so a selection across
  // one carried its hidden body. Only such a selection is rewritten.
  const onTranscriptCopy = (e: React.ClipboardEvent<HTMLDivElement>) => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
    const root = containerRef.current;
    if (!root) return;
    const range = sel.getRangeAt(0);
    // B76 / B87: list markers are CSS, so they are added; the plain flavour has no Markdown marks
    // (the "MD" button gives those). The HTML flavour stays the browser's.
    const plain = selectionPlainText(range, root);
    if (plain !== null) {
      e.preventDefault();
      e.clipboardData.setData("text/plain", plain);
      e.clipboardData.setData("text/html", visibleSelectionHtml(range));
      return;
    }
    const visible = visibleSelectionText(range, root);
    if (visible === null) return; // nothing hidden was in range — leave the browser to it
    e.preventDefault();
    e.clipboardData.setData("text/plain", visible);
  };

  const { paneEffortForStrip, restoredKnownAgents } = usePaneFacts({
    tab,
    messages,
    initInfo,
    restoredEffort,
    restoredAgents,
  });

  // L12 point 5: ONE question card, built here (it needs the key plans and the session id) and
  // rendered in the composer's slot; the footer branch is the fallback with no composer (a viewer).
  // T1817: a usage limit is a calm status row at the end, not a card; "Cancel the wait" is CC's Esc.
  const usageLimit = useCcStatus(sessionId)?.usageLimit ?? null;
  const usageLimitNotice =
    usageLimit && sessionId ? (
      <UsageLimitNotice
        limit={usageLimit}
        onCancel={() =>
          void ptyAutoWrite(sessionId, AUTO_CONTINUE_CANCEL, "stop-auto-continue").catch((err) =>
            console.error("cancel limit wait failed", err),
          )
        }
      />
    ) : null;

  // B183 (7): a pane closed during a picked answer's 180 ms hold drops it (no keys from a closed view).
  useAuqHoldRelease(sessionId);
  // B517: the pane's sign-in card while its session is signed out.
  const signedOut = useLoginStore((s) => s.signedOutByTab[tab.tabId] ?? null);
  const { auqCard, usageCard, pluginCard: pluginOnlyCard, feedbackCard } = buildTuiCards({
    sessionId,
    auq,
    ptyMenu,
    pluginTui: rawPluginTui,
    usageTui,
    feedbackTui,
    auqDriving,
    auqNotice,
    setAuqDriving,
    setAuqNotice,
    auqDrivingRef,
    screenMenuRef,
    transcriptText: ptyMenu?.pendingText ? assistantTextSinceLastPrompt(messages) : "",
    // B250 A13: a Write card shows the whole file from the transcript, not the screen's tail of it.
    pendingFile: ptyMenu?.source === "permission" ? pendingWriteFile(ptyMenu, messages) : null,
    signedOut,
  });
  const pluginCard = rawPluginTui ? pluginOnlyCard : feedbackCard;
  // B147: the composer's send waits while the amber "Unsent text" row is up (send-message.ts).
  const ccInputHeld = Boolean(tuiComposer) && !ptyMenu;
  useEffect(() => {
    useComposerStore.getState().setCcInputHeld(tab.tabId, ccInputHeld);
  }, [tab.tabId, ccInputHeld]);
  // B250 B13: his `/compact` runs - the spinner row and the header name the compaction.
  // B391: the Esc confirm card asks about a running turn; a turn that ended on its own closes it.
  useEffect(() => {
    if (!turnState.inProgress) useEscConfirmStore.getState().close(tab.tabId);
  }, [turnState.inProgress, tab.tabId]);
  const compacting = turnState.inProgress && compactPending(messages);
  useEffect(() => {
    usePaneActivityStore.getState().setCompacting(tab.tabId, compacting);
  }, [tab.tabId, compacting]);

  return (
    <>
    {/* L12 point 5: the card lives where the input box was - a portal, not a second card. */}
    {pluginTui && auqSlot ? createPortal(pluginCard, auqSlot) : null}
    {usageTui && !pluginTui && auqSlot ? createPortal(usageCard, auqSlot) : null}
    {/* T1881: the question card sits at the end of the conversation at full height (the footer). */}
    <div data-testid="transcript" ref={(el) => { containerRef.current = el; setScrollContainerEl(el); }} className="lc-stream-view" onCopy={onTranscriptCopy} style={{
      flex: 1,
      minHeight: 0,
      overflowY: "auto",
      // T1751: the GUARD - a pane never scrolls sideways; overflow is clipped. The fix is the
      // reserved gutter in `.lc-assistant-msg`.
      overflowX: "hidden",
      // T604: bottom margin so the last message does not sit flush on the input. T1841: the column's
      // edges are ONE token set (`.lc-pane`), shared by the composer, statusline and subagent strip.
      padding: "12px var(--lc-col-pad-l) 8px var(--lc-col-pad-l)",
      scrollbarGutter: "stable",
      background: "var(--bg-base)",
      fontFamily: "var(--font-body)",
      userSelect: "text",
      WebkitUserSelect: "text",
      // s813: Virtuoso disables native scroll anchoring on its own elements, not on this
      // customScrollParent; both correcting scrollTop made the view drift after the wheel stopped.
      overflowAnchor: "none",
      // B289 (measured in the gate, four panes, 856 action rows mounted): the running group header's
      // gloss and the spinner's asterisk cost 529 ms/s of main-thread time with this scroller painted
      // on the main thread, 264 with it composited - every frame of a composited animation inside a
      // non-composited scroller re-walks the scroller's paint. `scroll-position` is the one hint
      // that promotes the scroller without making it a containing block (no transform, no
      // `contain: paint`), so popovers and the lightbox keep their viewport coordinates.
      // B395 (MEASURED, scripts/perf/window.mjs PERFW_LAYERS=1): the hint has a price. Chrome gives
      // every positioned box inside the composited scroller its own layer ("Overlap": user bubbles,
      // hover timestamps, copy buttons, with T1827's `contain: paint` every row - 291 of 319 layers
      // at four busy panes; 18 remain without the hint), and Layerize took ~400 ms per 2 s while the
      // panes streamed. Without the hint nine-panes read five working 239 -> 156 ms/s, idle 33 -> 24;
      // the window resizes did not move (they wait on React / Virtuoso and layout, not on layers);
      // and busy-run's wheel under load got WORSE in the one quiet pair (to-frame p50 36 -> 79 ms,
      // frames over 50 ms 1 -> 9), noise elsewhere. Scrolling is his open complaint (B373 d), so the
      // hint stays; `isolation: isolate`, `contain: none` on rows and a `:hover`-only hint were
      // tried and do not take the layers away (the hover one lost wheel events).
      // B409 (MEASURED, scripts/perf/layer-bisect.mjs + PERFW_CSS A/B): the avalanche was Chromium's
      // LCD-text rule at device scale factor 1, not the positioned children. A row whose text sits on
      // a known-opaque fill (the user bubble) may not merge into a contents layer that is not fully
      // opaque - and this one is not: `scrollbar-gutter: stable` keeps the scroller's background in
      // the container layer, and a working pane's transcript is transparent on purpose (shell.css).
      // That row got its own layer, each following row overlapped it (T1827's clip margin) and got
      // one too. The bubble's fill is now 99 % opaque (UserTextMessage): 310 -> 35 layers at four
      // busy panes, dsf 1; dsf 2 unchanged. An opaque block inside the scroller did NOT help here.
      willChange: "scroll-position",
    }}>
      {/* T1783: the cap is one level below the scroller, so the scrollbar hugs the pane's edge. */}
      <ContentWidthBlock>
      <ConversationExportButton
        messages={messages}
        sessionId={tab.session?.session_id}
        meta={{
          agentLabel: tab.label ?? tab.agentId,
          model: initInfo?.model,
          sessionUuid: tab.session?.session_id,
        }}
        // T757: resumed panes render only the tail; the export fetches the FULL transcript + live msgs.
        resolveFull={
          resumeUuid && transcriptDir
            ? async () => {
                const transcript = await readResumeTranscript(transcriptDir, resumeUuid);
                // B494: the file up to the resume; the turns since are the live ones below
                const fullHistoric = transcriptToRenderedMessages(cutFull(transcript));
                const live = messages.filter((m) => !m.id.startsWith("history-"));
                return [...fullHistoric, ...live];
              }
            : undefined
        }
      />
      <ClaudeBanner
        info={initInfo}
        fallbackCwd={tab.session?.working_dir ?? ""}
        agentId={tab.agentId}
        effort={tab.overrides.effort ?? "auto"}
        claudeMdSize={claudeMdSize}
        // s835: the session's resolved model (no statusline-text source).
        ccModel={tab.session?.model ?? null}
        // B493 (19): a resumed pane's guess is the model its transcript last ran on.
        tabId={tab.tabId}
        resumeUuid={tab.overrides.resume_uuid}
        // T1769: the session the pane runs NOW, `/model` changes included.
        sessionId={sessionId}
      />
      {/* T617: the hidden xterm for PTY sessions: it answers queries (claude renders at full FPS) and
          its live status feeds the SpinnerRow. Never shown. */}
      {sessionId && (
        <PtyLiveStatus
          sessionId={sessionId}
          ready={tab.status === "ready"}
          onStatus={(raw) => {
            // The pane's turn machine filters the row (B252: a finished turn's leftover spinner is no
            // status, B394: unless its clock still moves) and arms or closes the turn from it (s837
            // point 29; B250 B7: not while a full-screen view opens); T1884: two stable slots.
            const step = turnSignal(tab.tabId, { kind: "screenStatus", status: raw, now: Date.now(), armsTurn: spinnerArmsTurn(fullScreenViewRef.current) });
            setPtyActivity((prev) => mergeStatusFrame(prev, shownStatus(step), Date.now()));
          }}
          onTurnDoneRow={(doneRow) => {
            // B317: Claude Code is idle with its done line drawn; the transcript's turn end lands
            // seconds later. The machine ends the turn now (B181: not a compaction's); the `result`
            // adds the done line when it comes, with Claude Code's own duration.
            const compacting = Boolean(usePaneActivityStore.getState().byTab[tab.tabId]?.compacting);
            if (endedBy(turnSignal(tab.tabId, { kind: "screenDoneRow", doneRow, now: Date.now(), compacting }))) setPtyActivity(null);
          }}
          onScreenNotice={({ key, text }) => {
            // B573 (g) (QA C43): Claude Code's notice that MCP choices hold for this session only
            // reaches no transcript; it joins the conversation once, as its other notices do. Once
            // per KIND of notice: a resize re-cuts the row and its rebuilt words may differ.
            if (shownNoticesRef.current.has(key)) return;
            shownNoticesRef.current.add(key);
            appendSystemMsg(`${CC_NOTICE_PREFIX}${text}`);
          }}
          onActive={() => {
            // B317: a moving spinner is a running turn, whatever the screen's last turn end said;
            // T617: Claude Code IS working (even with no JSONL events) - the stuck-turn clock resets
            turnSignal(tab.tabId, { kind: "screenLive", now: Date.now() });
            setStuckTurn(false); // React bails out if already false (no re-render churn)
          }}
          onMenu={(menu) => {
            screenMenuRef.current = menu;
            dispatchAuq({ kind: "buffer-menu", menu });
          }}
          onPluginTui={setPluginTui}
          onFeedbackTui={setFeedbackTui}
          onUsageTui={setUsageTui}
          onComposer={handleComposer}
          onReply={onScreenReply}
          onCcQueue={setCcQueueScreen}
          onSurvey={setSurvey}
        />
      )}
      {captureToast && (
        <div
          role="status"
          style={{
            // B493 (10): top right, never over the footer and the input box.
            position: "fixed", top: 56, right: 18, zIndex: 60,
            background: "var(--bg-surface)", border: "1px solid var(--border-strong)", borderRadius: 6,
            padding: "8px 12px", fontSize: 12, color: "var(--fg-primary)",
            boxShadow: "var(--shadow-toast)", maxWidth: 520, wordBreak: "break-all",
          }}
        >
          {captureToast}
        </div>
      )}
      <HistoryControls
        resumeLoading={resumeLoading}
        messageCount={messages.length}
        olderCount={olderCount}
        parseCapped={parseCapped}
        loadingFull={loadingFull}
        onShowOlder={showOlderHistoric}
        onLoadFull={loadFullHistory}
      />
      {/* B250 A4: the row of the call a permission card asks about says it waits for approval. */}
      <PendingApprovalContext.Provider value={permissionCardText(ptyMenu)}>
      <BackgroundOutcomesContext.Provider value={backgroundOutcomes}>
      <Messages
        messages={conversation}
        verbose={false}
        isTranscriptMode={false}
        scrollParent={scrollContainerEl}
        scrollToEndKey={resumeScrollKey}
        onAway={setAway}
        turnInProgress={turnState.inProgress}
        // B415: a card asking him (question, permission) pauses the turn; its groups stay open
        turnPaused={Boolean(ptyMenu)}
        sessionId={sessionId}
        cwd={tab.session?.working_dir}
        isBackground={!isActive}
        // B108: a PTY pane showed the reply live; the landed row replaces it without a second fade.
        fadeReplies={false}
        restoredAgents={restoredKnownAgents}
        footer={
          pluginTui && !auqSlot ? (
            pluginCard
          ) : usageTui && !auqSlot ? (
            usageCard
          ) : (ptyMenu || signedOut) && !pluginTui && !usageTui ? (
            // B517: a signed-out session's card stands here with no screen open too
            auqCard
          ) : (
            renderTurnFooter({
              tab,
              sessionId,
              turnState,
              spinnerPhase,
              ptyActivity: liveActivity,
              showLiveReply,
              liveReply,
              ptyMenu,
              pluginTui,
              usageTui,
              usageLimitNotice,
              openingView: fullScreenView?.phase === "opening" ? fullScreenView.name : null,
              transcriptBlind,
              stuckTurn,
              appendSystemMsg,
              compacting,
            })
          )
        }
      />
      </BackgroundOutcomesContext.Provider>
      </PendingApprovalContext.Provider>
      {/* Audit 2026-11-20: the tip pointed at "the field below" while a question, a menu or a live
          reply read off the screen held the pane (the field is replaced then, and the transcript
          can still be empty after a long screen-only exchange). Only an empty, quiet pane gets it. */}
      {messages.length === 0 && initInfo && !ptyMenu && !liveReply && !pluginTui && !usageTui && (
        <div style={{
          marginTop: 16,
          padding: 12,
          background: "var(--bg-surface)",
          borderRadius: 6,
          fontSize: 12,
          color: "var(--fg-muted)",
        }}>
          <Lightbulb size={13} aria-hidden style={{ verticalAlign: "-2px" }} /> <strong>Try</strong> "Hi" or "/help" — type it in the field below + Enter
        </div>
      )}
      </ContentWidthBlock>
    </div>
    {/* s813: CC's task list sits PINNED between the conversation and the input row, outside the
        scroll container. */}
    <div style={{ flexShrink: 0, padding: "0 var(--lc-col-pad-r) 0 var(--lc-col-pad-l)", background: "transparent", position: "relative" }}>
      {/* T1769 point 8: the end button, bottom-right of the stream, muted, gone at the end. B126: at the
          column's own right edge (not past the conversation, over the copy gutter). */}
      {awayFromEnd && (
        <ContentWidthBlock testId="jump-to-end-width-block">
          <div style={{ position: "relative" }}>
            <button
              type="button"
              // B183 (24): rises in (120 ms) when a scroll took him away
              className={awayLive ? "lc-jump-to-end lc-enter-rise" : "lc-jump-to-end"}
              data-testid="jump-to-end"
              onClick={scrollToEnd}
              title="Back to the end of the conversation"
            >
              <ArrowDown size={12} aria-hidden /> end
              {newWhileAway > 0 && <span className="count">{newWhileAway}</span>}
            </button>
          </div>
        </ContentWidthBlock>
      )}
      {/* s813: unsent text in claude's OWN terminal composer; the next send would APPEND to it. */}
      {tuiComposer && !ptyMenu && (
        <TuiComposerBanner
          tuiComposer={tuiComposer}
          sessionId={sessionId}
          unsentInInput={unsentInInput}
          onDismiss={() => setTuiComposer(null)}
        />
      )}
      {/* B6: running background commands (hidden when none) and the subagent panel, in the SAME
          width block as the conversation (B14, T1829). B64: the panel steps aside while a question
          card waits (hidden, not unmounted). B127: chip and panel share one line; an open panel
          wraps under it ("Row"). */}
      <ContentWidthBlock testId="bottom-stack-width-block">
        <div className="lc-bstack">
          <div data-testid="background-chip-width-block" className="lc-bstack-bg">
            <BackgroundCommandsChip messages={messages} onRunningChange={setBgCommandsRunning} processStartedAt={tab.session?.process_started_at ?? null} sessionId={sessionId ?? null} cwd={tab.session?.working_dir ?? null} />
          </div>
          <div data-testid="subagents-width-block" className="lc-bstack-agents" hidden={(Boolean(ptyMenu) && !pluginTui && !usageTui) || undefined}>
            <SubagentStrip
              onRunningChange={setSubagentsRunning}
              messages={messages}
              sessionId={sessionId}
              {...paneEffortForStrip}
              paneModel={paneModelForStrip}
              restoredReports={restoredReports}
              restoredClosedDispatches={restoredClosedDispatches}
              restoredAgents={restoredAgents}
              workingDir={tab.session?.working_dir ?? transcriptDir ?? undefined}
              tabId={tab.tabId}
            />
          </div>
          {/* B525 (the maintainer's pick S1): the task list joins the row, in the conversation's width */}
          <div data-testid="tasks-width-block" className="lc-bstack-tasks">
            <TaskChecklist messages={messages} drawerKey={sessionId ?? tab.tabId} />
          </div>
        </div>
      </ContentWidthBlock>
      {survey && sessionId && (
        <ContentWidthBlock testId="session-survey-width-block">
          <SessionSurveyRow
            survey={survey}
            // His click, so a plain key send like the raw terminal's - one key, no Enter.
            onAnswer={(key) => void ptySendKeys(sessionId, key).catch((e) => console.error("session survey answer failed", e))}
          />
        </ContentWidthBlock>
      )}
      {openRecap && (
        <ContentWidthBlock testId="recap-away-width-block">
          <RecapAwayCard recap={openRecap} />
        </ContentWidthBlock>
      )}
      <ContentWidthBlock testId="mid-turn-tray-width-block">
        <MidTurnTray
          tabId={tab.tabId}
          sessionId={sessionId}
          ccItems={ccQueued}
          ccQueueOnScreen={ccQueueScreen !== null}
          onCcSendNow={ccSendNow}
          onCcEdit={ccEdit}
          onCcRemove={ccRemove}
          inCcQueue={(m) => (sessionId ? ledgerHas(sessionId, messageText(m)) : false)}
        />
      </ContentWidthBlock>
    </div>
    </>
  );
}

// B406: the pane shell re-renders on every clock tick and heartbeat (its attention, warmth and
// signal age with `now`); the transcript body does not show the clock, so it re-renders only when
// its tab or activeness changed (the tab object is replaced only when one of its fields is).
export const StreamView = memo(StreamViewImpl);

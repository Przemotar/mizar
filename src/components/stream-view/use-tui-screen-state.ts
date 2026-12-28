// T1825: the state of the screens Claude Code owns in the terminal - the question (AUQ) lifecycle
// and its hold timer, the `/plugin` and `/usage` screens, the composer slot the cards render in,
// the "menu on screen" flag the queue drain reads, and the debounced mirror of claude's own input
// line. Moved out of StreamView.tsx unchanged; StreamView calls it where these hooks were.

import { useCallback, useEffect, useRef, useState } from "react";
import type { Tab } from "@/stores/tabsStore";
import type { PluginTuiScreen } from "@/lib/pty-plugin-tui";
import type { FeedbackTuiScreen } from "@/lib/pty-feedback-tui";
import type { DialogTuiScreen } from "@/lib/pty-dialog-tui";
import type { UsageTuiScreen } from "@/lib/pty-usage-tui";
import type { AuqMenu } from "@/lib/pty-auq";
import {
  auqReduce,
  AUQ_INITIAL,
  AUQ_TRANSCRIPT_GRACE_MS,
  type AuqLifecycleState,
  type AuqEvent,
} from "@/lib/auq-lifecycle";
import { useComposerStore } from "@/stores/composerStore";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import { isStartupDialog } from "@/lib/startup-notice";
import { useUnreadScreenStore } from "@/stores/unreadScreenStore";
import { useActivityLineStore } from "@/stores/activityLineStore";
import { askFromMenu } from "@/lib/activity-line";
import { setSessionAsking } from "@/lib/ipc/sessions";

export function useTuiScreenState({ tab }: { tab: Tab }) {
  // s797 (T1652): the question card and the id it must stay in sync with are ONE state with ONE
  // writer, and every transition that touches them is named in `auq-lifecycle`. They used to be a
  // useState plus a useRef written by hand at six sites — which is how a clear at one site could
  // silently contradict a set at another and make every question invisible. The reducer is covered
  // by `auq-lifecycle.test.ts`, which drives this exact event sequence deterministically (the live
  // path cannot be: it needs the model to actually call the tool, and s792 asked six times and got
  // prose every time).
  const [auq, setAuq] = useState<AuqLifecycleState>(AUQ_INITIAL);
  const ptyMenu = auq.menu;
  // T1778 — Claude Code's `/plugin` TUI, when that is the screen. Plain state, not the AUQ
  // reducer: this screen has no transcript half to stay in sync with (Claude Code writes nothing
  // to the JSONL while it is up), so the buffer is its only source and "on screen / gone" is the
  // whole lifecycle.
  const [pluginTui, setPluginTui] = useState<PluginTuiScreen | null>(null);
  const [usageTui, setUsageTui] = useState<UsageTuiScreen | null>(null);
  // B117 - Claude Code's `/feedback` screens, the same plain state as the plugin TUI.
  const [feedbackTui, setFeedbackTui] = useState<FeedbackTuiScreen | null>(null);
  // B726: any dialog with unnumbered choices (/chrome and its kind), the same plain state.
  const [dialogTui, setDialogTui] = useState<DialogTuiScreen | null>(null);
  // L15 (owner, s845 09:30): the card does NOT repeat the message the question refers to. That
  // reverses T1755 obs 2 (the `precedingText` reader that lived here) - the maintainer's words: the message
  // belongs in the session's messages, and the question card belongs at the bottom, alone.
  const dispatchAuq = useCallback((evt: AuqEvent) => setAuq((s) => auqReduce(s, evt)), []);
  // s837 pt.2: a question the BUFFER saw before the transcript delivered this turn's assistant
  // message is held (see `auq-lifecycle`), so it cannot arrive on screen ahead of the text that
  // introduces it. The assistant message releases it; this timer is the bound, so a menu with no
  // transcript behind it (resume dialog, trust screen) still reaches the operator.
  // s839: keyed on WHICH hold it is, never on the held menu OBJECT. The TUI repaints its menu and
  // the poller republishes the card on every rendered change, so an object-keyed timer restarted
  // with each repaint — the bound was not a bound, and a question could wait behind it indefinitely
  // while the terminal showed it (owner, s839: "session looks hung until I open the raw terminal").
  const holdId = auq.held ? auq.holdId : null;
  // T1852: what the TERMINAL shows right now (the poller's settled-frame parse), kept apart from the
  // card. The card may be built from the transcript; the keys are aimed and verified on the screen.
  const screenMenuRef = useRef<AuqMenu | null>(null);
  // One card action at a time: a second click while the first still waits for Claude Code to
  // redraw would land on the NEXT question.
  const auqDrivingRef = useRef(false);
  const [auqDriving, setAuqDriving] = useState(false);
  /** why the last card action stopped, shown in the card until the question changes */
  const [auqNotice, setAuqNotice] = useState<string | null>(null);
  const asked = auq.menu?.screenKey ?? auq.menu?.header ?? null; // two permissions share a header
  useEffect(() => setAuqNotice(null), [asked]);
  useEffect(() => {
    if (holdId === null) return;
    const t = window.setTimeout(() => dispatchAuq({ kind: "hold-release" }), AUQ_TRANSCRIPT_GRACE_MS);
    return () => window.clearTimeout(t);
  }, [holdId, dispatchAuq]);

  useEffect(() => {
    const tabId = tab.tabId;
    return () => useComposerStore.getState().forgetTab(tabId);
  }, [tab.tabId]);
  // L12 point 5 — where the question card renders: the composer's own slot, in place of the input
  // box. Null while no menu is open (the composer is a normal input box then).
  const auqSlot = useComposerStore((s) => s.auqSlotByTab[tab.tabId] ?? null);

  // B440 (the maintainer's pick 2026-11-02): a prompt no reader recognised on a newer Claude Code (B425's note)
  // is most likely a question: it counts as a menu that asks - the "question" word, the warmth and
  // its sound, the drain holds, and a send is refused with the way to the terminal.
  const sessionId = tab.session?.session_id;
  const unread = useUnreadScreenStore((s) => (sessionId ? s.bySession[sessionId] != null : false));
  // s813: publish "a TUI menu is on screen" so PaneShell's queue drain HOLDS — a drained CR would
  // blindly answer the menu (this is exactly how the resume dialog got auto-answered into /compact).
  // T1778: the `/plugin` TUI is a menu on screen in exactly the same sense - a queued CR
  // drained into it would pick whatever row the caret happens to sit on.
  const menuOnScreen = ptyMenu != null || pluginTui != null || usageTui != null || feedbackTui != null || dialogTui != null || unread;
  // B323: the /usage (/cost) report alone asks nothing - no "question" while it is up (unless
  // the poller saw a menu drawn with it). B324: nor does the /plugin screen - he opened it
  // himself by a slash command; Claude Code is not asking him anything. B358 (c): nor /feedback.
  const reportOnly =
    ptyMenu == null &&
    !unread &&
    (usageTui != null || pluginTui != null || feedbackTui != null || dialogTui != null) &&
    !usageTui?.asks &&
    !pluginTui?.asks &&
    !feedbackTui?.asks;
  useEffect(() => {
    // B250 M2: a start-up question holds a typed message in the queue instead of refusing it.
    usePaneActivityStore.getState().setMenuOpen(tab.tabId, menuOnScreen, isStartupDialog(ptyMenu), reportOnly);
  }, [menuOnScreen, ptyMenu, reportOnly, tab.tabId]);
  // SEC F (security review 27.11, D0028): the same screen state tells Rust that this session asks,
  // so text sent from outside the app (`/orchestrator/write`) cannot answer the question or the
  // permission prompt. Every pane reports, in whichever window (an outside spawn opens a detached one).
  const asksNow = menuOnScreen && !reportOnly;
  useEffect(() => {
    if (!sessionId || !asksNow) return;
    const pane = tab.tabId;
    void setSessionAsking(sessionId, pane, true).catch(() => undefined);
    return () => void setSessionAsking(sessionId, pane, false).catch(() => undefined);
  }, [sessionId, asksNow, tab.tabId]);
  // B437: what the card asks is the pane's activity line while it asks (the store keeps the same
  // words through the menu's repaints - a permission's countdown redraws it every second).
  useEffect(() => {
    useActivityLineStore.getState().setAsk(tab.tabId, askFromMenu(ptyMenu, unread));
  }, [ptyMenu, unread, tab.tabId]);
  useEffect(() => {
    const tabId = tab.tabId;
    return () => useActivityLineStore.getState().setAsk(tabId, null);
  }, [tab.tabId]);

  // s813 (user: "it does not carry over what is typed in the terminal"): mirror of the TUI composer.
  // Text can sit in claude's own input invisibly to this UI — typed by hand in the ▦ preview, or
  // RESTORED by claude code (the interrupted-auto-compact "/compact " case). Debounced 1.2s: our
  // own submit path parks text there for ~350ms before the CR, and that flash is not news.
  const [tuiComposer, setTuiComposer] = useState<string | null>(null);
  const [tuiComposerCut, setTuiComposerCut] = useState(false); // B891: only its first paragraph is read
  const composerTimerRef = useRef<number | null>(null);
  const handleComposer = useCallback((text: string | null, cut = false) => {
    if (composerTimerRef.current) {
      window.clearTimeout(composerTimerRef.current);
      composerTimerRef.current = null;
    }
    if (!text || !text.trim()) {
      setTuiComposer(null);
      return;
    }
    composerTimerRef.current = window.setTimeout(() => {
      setTuiComposer(text);
      setTuiComposerCut(cut);
    }, 1200);
  }, []);
  useEffect(() => () => {
    if (composerTimerRef.current) window.clearTimeout(composerTimerRef.current);
  }, []);
  return {
    auq,
    ptyMenu,
    pluginTui,
    setPluginTui,
    usageTui,
    setUsageTui,
    feedbackTui,
    setFeedbackTui,
    dialogTui,
    setDialogTui,
    dispatchAuq,
    screenMenuRef,
    auqDrivingRef,
    auqDriving,
    setAuqDriving,
    auqNotice,
    setAuqNotice,
    auqSlot,
    tuiComposer,
    tuiComposerCut,
    setTuiComposer,
    handleComposer,
  };
}

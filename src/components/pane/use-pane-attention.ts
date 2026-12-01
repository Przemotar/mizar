// B654 (3), from PaneShell: a pane's attention (s825, lib/attention.ts) - ONE decision for the sound,
// the desktop toast and the lc-attention event, on the pane's edges: a real turn end (lastEndTurnTs
// advances only on a result; busy -> ready flickers mid-turn, T604), a menu opening (the agent waits
// on him), the session ending in an error, a worker's report, and the 5-hour window crossing its line.
// B629 (his pick 2026-11-24, variant 2): no notification on a first sighting, a grace before a turn
// counts as done, one toast per pane grouped per project and taken back when the pane is opened,
// and an in-app notice for a session not on screen while Mizar is in front (lib/notify-rules.ts).
import { useEffect, useRef, useState } from "react";
import { crossedQuotaThreshold, isAnnouncedTurnEnd, isNewWorkerReport, loadAttentionSettings, shouldNotify, toastText, type AttentionEvent, type AttentionSettings } from "@/lib/attention";
import { inAppNotice, sawLiveWork, turnStillEnded } from "@/lib/notify-rules";
import { createToastFolder } from "@/lib/toast-fold";
import { readLocalJson } from "@/lib/local-store";
import { asksDecision, usePaneActivityStore } from "@/stores/paneActivityStore";
import { useTabsStore } from "@/stores/tabsStore";
import { useInAppNoticeStore } from "@/stores/inAppNoticeStore";
import { currentAskText } from "@/lib/ask-text";
import { quietSilences, useQuietRulesStore } from "@/lib/quiet-rules";
import { tabAgentName } from "@/lib/agent-initials";
import { useWorkerReportStore } from "@/stores/workerReportStore";
import { useUsageQuota } from "@/lib/use-usage-quota";
import { attentionSound } from "@/lib/sound-feedback";
import { useWindowFocusStore } from "@/stores/windowFocusStore";
import { clearPaneToasts, notifyPaneReady } from "@/lib/tauri";
import type { PaneActivity } from "@/stores/paneActivityStore";
import type { Tab } from "@/stores/tabsStore";

// T1850: ONE folder for the window, so events of several panes inside the fold window become one
// toast ("3 sessions need you") and a quota crossing every pane reports is said once.
// B629: the panes with a toast in the Notification Center, taken back when the pane is opened.
const toasted = new Set<string>();

/** The one desktop toast (and the taskbar flash) every notification of the app goes out by. */
export function sendToast(t: { title: string; body: string; tabId?: string | null; sub?: string | null; project?: { id: string; name: string } | null; needsYou?: boolean }): void {
  const s = loadAttentionSettings();
  if (t.tabId) toasted.add(t.tabId);
  void notifyPaneReady(t.title, t.body, t.tabId, t.sub, t.project, { group: s.groupByProject, keep: s.keepNeedsYou && !!t.needsYou }).catch((err) =>
    console.warn("[notify_pane_ready] failed", err),
  );
  void import("@tauri-apps/api/window")
    .then(({ getCurrentWindow, UserAttentionType }) => getCurrentWindow().requestUserAttention(UserAttentionType.Informational))
    .catch(() => { /* outside Tauri */ });
}

const toastFolder = createToastFolder({
  isFocused: () => useWindowFocusStore.getState().focused,
  // B433 review: the card's words as they stand when the toast goes, not only when it opened.
  resolveAsk: currentAskText,
  send: sendToast,
});

// T302b session 123: the per-pane bell toggle persists in localStorage.
export const BELL_KEY_PREFIX = "claude-launcher:notify-pane:";
export const loadBellEnabled = (tabId: string): boolean => readLocalJson<boolean>(BELL_KEY_PREFIX + tabId, true) !== false;

/**
 * I0015 (his word 27.11: all of them): a notice that is not a pane's own turn - the usage limit
 * reset, a worktree note, a failed close - keeps the rules of the rest: Settings > Notifications and
 * Sound, the project's quiet rule, the pane's bell; while Mizar is in front, a notice in the corner.
 */
export function notifyNotice(n: { event: AttentionEvent; title: string; body: string; tabId?: string; projectId?: string }): void {
  const now = Date.now();
  const settings = loadAttentionSettings();
  const windowFocused = useWindowFocusStore.getState().focused;
  const projectId = n.projectId ?? useTabsStore.getState().tabs.find((t) => t.tabId === n.tabId)?.agentId;
  const muted = !!n.tabId && !loadBellEnabled(n.tabId);
  const quiet = !!projectId && quietSilences(useQuietRulesStore.getState().byProject[projectId], n.event, now);
  const v = quiet ? { sound: false, desktop: false } : shouldNotify({ event: n.event, settings, windowFocused, paneActive: false, paneMuted: muted, lastDesktopTs: 0, now });
  const notice = windowFocused && !quiet && !muted && settings.inAppNotice;
  window.dispatchEvent(new CustomEvent("lc-attention", { detail: { tabId: n.tabId ?? null, event: n.event, ...v, quiet, notice, windowFocused, paneActive: false, title: n.title } }));
  if (v.sound) attentionSound.play(n.event);
  if (v.desktop) sendToast({ title: n.title, body: n.body, tabId: n.tabId });
  else if (notice) useInAppNoticeStore.getState().push({ tabId: n.tabId ?? "", title: n.title, sub: null, body: n.body });
}

export function usePaneAttention({ tab, activity, asks, isActive, windowFocused, notifyEnabled }: {
  tab: Tab;
  activity: PaneActivity | undefined;
  asks: boolean;
  isActive: boolean;
  windowFocused: boolean;
  notifyEnabled: boolean;
}): void {
  const prevEndTurnTs = useRef<number>(activity?.lastEndTurnTs ?? 0);
  const prevMenuOpen = useRef<boolean>(asks);
  const lastDesktopTs = useRef<number>(0);
  const mountedAt = useRef(Date.now());
  const [attentionSettings, setAttentionSettings] = useState<AttentionSettings>(() => loadAttentionSettings());
  useEffect(() => {
    const onChange = () => setAttentionSettings(loadAttentionSettings());
    window.addEventListener("lc-attention-settings", onChange);
    return () => window.removeEventListener("lc-attention-settings", onChange);
  }, []);
  // B629: what a held turn end reads when its grace runs out - the values of that moment, not of
  // the render that scheduled it.
  const live = useRef({ windowFocused, isActive, notifyEnabled, attentionSettings });
  live.current = { windowFocused, isActive, notifyEnabled, attentionSettings };
  const fireAttention = (event: AttentionEvent) => {
    const now = Date.now();
    const { windowFocused, isActive, notifyEnabled, attentionSettings } = live.current;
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
    // B629 (variant 2, b): Mizar in front and this session not on screen - a notice in the corner.
    const { soloTabId, tabs } = useTabsStore.getState();
    const me = tabs.find((t) => t.tabId === tab.tabId);
    const onScreen = Boolean(me && !me.minimized && (soloTabId === null || soloTabId === tab.tabId));
    const notice = !quiet && notifyEnabled && inAppNotice({ windowFocused, paneOnScreen: onScreen, event, enabled: attentionSettings.inAppNotice });
    // Instrument: the app-driver audit listens here (audio + toasts are invisible to CDP).
    window.dispatchEvent(new CustomEvent("lc-attention", { detail: { tabId: tab.tabId, event, ...verdict, quiet, notice, windowFocused, paneActive: isActive } }));
    // T1850: one sound per event (set A).
    if (verdict.sound) attentionSound.play(event);
    if (notice) {
      const text = toastText(event, { project: tabAgentName(tab), session: sessionLabel });
      useInAppNoticeStore.getState().push({ tabId: tab.tabId, title: text.title, sub: text.sub, body: text.body });
    }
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
  // B629: a first sighting says nothing - this pane must have seen the session work (a turn that
  // ran, or his message) since it mounted. Declared before the turn-end effect: it reads this first.
  const sawLive = useRef(false);
  useEffect(() => {
    if (!sawLive.current && sawLiveWork(activity, mountedAt.current)) sawLive.current = true;
  }, [activity]);
  const firstSighting = () => live.current.attentionSettings.skipFirstSighting && !sawLive.current;
  // B629: the pane was opened - its toasts leave the Notification Center, its in-app notice goes.
  useEffect(() => {
    if (!isActive || !windowFocused) return;
    useInAppNoticeStore.getState().dismissTab(tab.tabId);
    if (attentionSettings.clearOnOpen && toasted.delete(tab.tabId)) {
      void clearPaneToasts(tab.tabId).catch(() => {
        /* outside Tauri, or nothing to take back */
      });
    }
  }, [isActive, windowFocused, tab.tabId, attentionSettings.clearOnOpen]);
  const grace = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (grace.current) clearTimeout(grace.current);
    },
    [],
  );
  // T1850: the session stopped with an error. Edge only: a pane already in error at mount is not news.
  const prevStatus = useRef(tab.status);
  useEffect(() => {
    const was = prevStatus.current;
    prevStatus.current = tab.status;
    if (tab.status === "error" && was !== "error") fireAttention("error");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab.status]);
  // T1850: a subagent filed its report; only reports newer than this pane's mount count.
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
    if (firstSighting()) return;
    // B629: held for the grace; dropped when the turn goes on (a subagent or a background job
    // woke it, a later end replaced it) or a menu came up meanwhile.
    if (grace.current) clearTimeout(grace.current);
    grace.current = setTimeout(() => {
      grace.current = null;
      const st = usePaneActivityStore.getState();
      if (!turnStillEnded(endTs, st.byTab[tab.tabId])) return;
      if (asksDecision(st, tab.tabId)) return;
      fireAttention("turn_done");
    }, live.current.attentionSettings.graceMs);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activity?.lastEndTurnTs]);
  useEffect(() => {
    const rising = asks && !prevMenuOpen.current;
    prevMenuOpen.current = asks;
    if (rising && !firstSighting()) fireAttention("decision");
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
}

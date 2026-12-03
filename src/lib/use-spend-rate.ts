// B398 Stage 2 + 3: the spend-rate driver behind the usage gauges - the sidebar's (`AppBar`) and the
// hidden sidebar's corner copy (`CornerUsage`). ONE driver for the window, however many gauges are
// mounted (the corner and the peek overlay's sidebar can be up together): refcounted, so the beat
// runs once and a fired alert is said once. The beat and the hand-off are `lib/spend-rate-driver.ts`;
// the alert's wording and channel `lib/spend-alert.ts`; what is drawn `lib/spend-rate-view.ts`.
//
// Two hooks, so a gauge's container holds no rate state:
// - `useSpendRateAlerts(vote)` (AppBar, CornerUsage): keeps the driver running and votes whether a
//   fired alert is said - true only where the rate row is on screen; a plan with a 5-hour figure
//   votes false and the episode is tracked silently.
// - `useDrawnSpendRate()` (the rate row, the corner's rate): what is drawn, re-rendered only when
//   the drawn text, tone, rounded sparkline or card lines change.

import { useEffect, useRef, useState } from "react";
import { useSpendRateStore, type SpendAlert } from "@/stores/spendRateStore";
import { useTabsStore } from "@/stores/tabsStore";
import { usePaneActivityStore } from "@/stores/paneActivityStore";
import { useAgentsStore } from "@/stores/agentsStore";
import { useWindowFocusStore } from "@/stores/windowFocusStore";
import { attentionSound } from "@/lib/sound-feedback";
import { sessionTabs, startSpendRateDriver, type SessionTabs } from "@/lib/spend-rate-driver";
import { workOwner } from "@/lib/work-owner";
import { useDetachedSessionsStore } from "@/stores/detachedSessionsStore";
import { startMachineUsageFeed } from "@/lib/machine-usage-feed";
import { handOffSpendAlert } from "@/lib/spend-alert";
import { drawRate, drawnKey, type DrawnRate, type SpendRateView } from "@/lib/spend-rate-view";

export type { SpendRateView } from "@/lib/spend-rate-view";

type AlertSink = (alert: SpendAlert, tabId: string | null) => void;

/** Says a fired alert: the main window only, through the attention channel. */
const realSink: AlertSink = (alert, tabId) => {
  void handOffSpendAlert(alert, tabId, {
    // the backend's own answer (the UI driver's command, registered in every build): reading the
    // label through the window API would need a capability the app does not grant
    windowLabel: () =>
      import("@/lib/tauri")
        .then(({ uiDriverWindowLabel }) => uiDriverWindowLabel())
        .then((label) => label || "main"),
    windowFocused: () => useWindowFocusStore.getState().focused,
    playSound: () => attentionSound.play("quota"),
    notify: (title, body, tab) => {
      void import("@/components/pane/use-pane-attention").then(({ sendToast }) => sendToast({ title, body, tabId: tab }));
    },
    dispatch: (detail) => window.dispatchEvent(new CustomEvent("lc-attention", { detail })),
  });
};

/** B453: the sidebar's name per agent id, for the card's per-agent rows. */
/** B651: the owner of a session no pane shows - from what the Inbox's reads saw of it (who started
 *  it, a run or not), else from the folder its usage records name. */
const ownerOf: NonNullable<SessionTabs["ownerOf"]> = (uuid, cwd) => {
  const o = useDetachedSessionsStore.getState().origins[uuid];
  return workOwner(useAgentsStore.getState().agents, { cwd: o?.cwd ?? cwd, spawnedByCwd: o?.spawnedByCwd, run: o?.run });
};

function agentLabels(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const a of useAgentsStore.getState().agents) out[a.id] = a.label;
  return out;
}

// The window's one driver.
let users = 0;
let stopDriver: (() => void) | null = null;
let latest: SpendRateView | null = null;
let sink: AlertSink = realSink;
const listeners = new Set<(v: SpendRateView) => void>();
/** Per mounted gauge container: does it want the alert said (its rate row is on screen)? */
const alertVotes = new Map<symbol, boolean>();

function publish(v: SpendRateView): void {
  latest = v;
  for (const l of listeners) l(v);
}

function startShared(): () => void {
  const store = useSpendRateStore;
  // B452: every session on the machine, not only Mizar's
  const stopFeed = startMachineUsageFeed({ ingest: (rs) => store.getState().ingestMachineUsage(rs) });
  const stopDriver = startSpendRateDriver({
    evaluate: (nowMs) => store.getState().evaluate(nowMs),
    noteSubagents: (uuid, n) => store.getState().noteSubagents(uuid, n),
    lastAlert: () => store.getState().lastAlert,
    sessions: () => ({ ...sessionTabs(useTabsStore.getState().tabs, usePaneActivityStore.getState().byTab, agentLabels()), ownerOf }),
    onSnapshot: (snap) => publish({ snap, known: store.getState().machineFeed || Object.keys(store.getState().marks).length > 0 || snap.ratePerH > 0 }),
    onAlert: (alert, tabId) => {
      if (![...alertVotes.values()].some(Boolean)) return;
      sink(alert, tabId);
    },
    onSpend: (cb) => store.subscribe((s, prev) => {
      if (s.minutes !== prev.minutes) cb();
    }),
  });
  return () => {
    stopFeed();
    stopDriver();
  };
}

function acquire(): void {
  users += 1;
  if (users === 1) stopDriver = startShared();
}

function release(): void {
  users = Math.max(0, users - 1);
  if (users === 0 && stopDriver) {
    stopDriver();
    stopDriver = null;
  }
}

/** Keeps the window's driver running while mounted; `vote`: say a fired alert (the rate row is
 *  on screen here). */
export function useSpendRateAlerts(vote: boolean): void {
  const id = useRef<symbol>(Symbol("spend-rate-gauge"));
  const voteRef = useRef(vote);
  voteRef.current = vote;
  useEffect(() => {
    const me = id.current;
    alertVotes.set(me, voteRef.current);
    acquire();
    return () => {
      alertVotes.delete(me);
      release();
    };
  }, []);
  useEffect(() => {
    alertVotes.set(id.current, vote);
  }, [vote]);
}

/** What the rate row draws; a new value only when something drawn changed. */
export function useDrawnSpendRate(): DrawnRate {
  const [drawn, setDrawn] = useState<DrawnRate>(() => drawRate(latest));
  const key = useRef(drawnKey(drawn));
  useEffect(() => {
    const onView = (v: SpendRateView) => {
      const d = drawRate(v);
      const k = drawnKey(d);
      if (k === key.current) return;
      key.current = k;
      setDrawn(d);
    };
    listeners.add(onView);
    acquire();
    if (latest) onView(latest);
    return () => {
      listeners.delete(onView);
      release();
    };
  }, []);
  return drawn;
}

/** Test seams. */
export function __spendRateUsersForTests(): number {
  return users;
}
export function __publishSpendViewForTests(v: SpendRateView): void {
  publish(v);
}
export function __setSpendAlertSinkForTests(fn: AlertSink | null): void {
  sink = fn ?? realSink;
}
export function __resetSpendRateDriverForTests(): void {
  latest = null;
}

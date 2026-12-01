// B622: what a turn end on an API error lets him do, carried out.
//   Retry             - his last message goes again, once, through the pane's composer.
//   Resume at reset   - for a usage limit (the record's `quotaLimits.resetsAt`): the same, a minute
//                       after the reset (the window opens on the server's clock).
//   Snooze until reset - the pane stops waiting for him now (seen); at the reset it asks again
//                       (unread) with one desktop toast.
// A plan belongs to one error of one session in one pane: a later turn end, a new session in the pane
// or the pane gone drops it, and nothing is sent then. Not kept across a restart.
// With no composer to take it (none mounted, a subagent's view open) the message joins the pane's held
// queue, which sends it with every guard of the send path (ready, no open menu, the same session).

import { useEffect } from "react";
import { create } from "zustand";
import type { Resend } from "@/lib/api-error-record";
import { sendThroughComposer } from "@/lib/composer-send";
import { notifyNotice } from "@/components/pane/use-pane-attention";
import { markUnread, noteSeen } from "@/stores/paneSignalStore";
import { useQueueStore } from "@/stores/queueStore";
import { useTabsStore } from "@/stores/tabsStore";

/** The reset as the server counts it can trail ours by seconds. */
const RESET_MARGIN_MS = 60_000;

export type ResetPlan = { kind: "resume" | "snooze"; at: number; msgId: string; sessionId: string };
/** What became of a Retry, per error: sent, or refused by the composer (back in the box). */
export type RetryOutcome = "sent" | "in-box";

interface ResetPlanState {
  byTab: Record<string, ResetPlan>;
  retried: Record<string, RetryOutcome>;
  set: (tabId: string, plan: ResetPlan | null) => void;
  mark: (msgId: string, outcome: RetryOutcome) => void;
}

export const useResetPlanStore = create<ResetPlanState>((set) => ({
  byTab: {},
  retried: {},
  set: (tabId, plan) =>
    set((s) => {
      const next = { ...s.byTab };
      if (plan) next[tabId] = plan;
      else delete next[tabId];
      return { byTab: next };
    }),
  mark: (msgId, outcome) => set((s) => ({ retried: { ...s.retried, [msgId]: outcome } })),
}));

const timers = new Map<string, number>();

/** The pane still shows the session the plan was made for. */
function sameSession(tabId: string, sessionId: string): boolean {
  return useTabsStore.getState().tabs.some((t) => t.tabId === tabId && t.session?.session_id === sessionId);
}

/** His last message, again, for the error `msgId` of `sessionId` in this pane - once. */
export function resendNow(tabId: string, sessionId: string, msgId: string, resend: Resend): void {
  const store = useResetPlanStore.getState();
  if (store.retried[msgId] || !sameSession(tabId, sessionId)) return;
  store.mark(msgId, "sent");
  const item = { id: `retry-${msgId}`, text: resend.text, queuedAt: new Date().toISOString(), sessionId, attachmentPaths: resend.attachmentPaths };
  const refused = () => useResetPlanStore.getState().mark(msgId, "in-box");
  if (sendThroughComposer(tabId, item, () => {}, refused)) return;
  useQueueStore.getState().push(tabId, resend.text, sessionId, undefined, resend.attachmentPaths);
}

function fireAt(resetsAt: number, now: number): number {
  return Math.max(now, resetsAt + RESET_MARGIN_MS);
}

export function cancelResetPlan(tabId: string): void {
  const t = timers.get(tabId);
  if (t !== undefined) window.clearTimeout(t);
  timers.delete(tabId);
  useResetPlanStore.getState().set(tabId, null);
}

/** Run `fire` at the plan's time, only if the pane still shows its session and the plan stands. */
function arm(tabId: string, plan: ResetPlan, now: number, fire: () => void): void {
  cancelResetPlan(tabId);
  useResetPlanStore.getState().set(tabId, plan);
  timers.set(
    tabId,
    window.setTimeout(() => {
      const still = useResetPlanStore.getState().byTab[tabId];
      cancelResetPlan(tabId);
      if (still?.msgId === plan.msgId && sameSession(tabId, plan.sessionId)) fire();
    }, plan.at - now),
  );
}

/** Resume at reset: his last message goes again once the limit has reset. */
export function resumeAtReset(tabId: string, sessionId: string, msgId: string, resetsAt: number, resend: Resend, now = Date.now()): void {
  arm(tabId, { kind: "resume", at: fireAt(resetsAt, now), msgId, sessionId }, now, () => resendNow(tabId, sessionId, msgId, resend));
}

/** Snooze until reset: quiet now, asked again (and one toast) once the limit has reset. */
export function snoozeUntilReset(tabId: string, sessionId: string, msgId: string, resetsAt: number, label: string, now = Date.now()): void {
  noteSeen(tabId, now);
  arm(tabId, { kind: "snooze", at: fireAt(resetsAt, now), msgId, sessionId }, now, () => {
    markUnread(tabId);
    notifyNotice({ event: "turn_done", title: "Usage limit reset", body: `${label} can go on now.`, tabId });
  });
}

/** A plan whose error is no longer the pane's newest turn end (a later turn, his new message) goes. */
export function useDropResetPlan(sessionId: string | undefined, end: { msgId: string } | null): void {
  const tabId = useTabsStore((s) => (sessionId ? s.tabs.find((t) => t.session?.session_id === sessionId)?.tabId : undefined));
  const planFor = useResetPlanStore((s) => (tabId ? s.byTab[tabId]?.msgId : undefined));
  const endId = end?.msgId;
  useEffect(() => {
    if (tabId && planFor && planFor !== endId) cancelResetPlan(tabId);
  }, [tabId, planFor, endId]);
}

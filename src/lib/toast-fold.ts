// T1850 (owner s850): desktop toasts, redesigned. Several events of one pane inside a short window
// fold into ONE toast instead of a stack of them; the title names the session, the body says what
// happened; a click (Windows) brings the launcher up on that pane.
// B629 (his pick 2026-11-24, variant 2): one toast per pane, never one for several sessions - the
// Notification Center groups them per project, and opening a pane takes its own toasts back.
// Toasts fire only while the window is unfocused (owner rule, `preferences/ui.md` 26) - checked
// when an event is queued (`shouldNotify`) and again when the fold is sent.

import { EVENT_BODY, toastText, type AttentionEvent } from "@/lib/attention";
import type { AskText } from "@/lib/ask-text";

export interface ToastItem {
  /** The pane this event is about; null for window-wide events (the 5-hour quota). */
  tabId: string | null;
  session: string;
  event: AttentionEvent;
  /** B433: the project's name (the toast's title names it) and id (its quiet rule); absent = the
   *  session stands for it, as before. */
  project?: string;
  projectId?: string | null;
  /** B433: what the card asks (decision events, the words switch on); null = none. */
  ask?: AskText | null;
  /** B433: the words switch was on - the folder re-reads the ask when it sends (`resolveAsk`). */
  words?: boolean;
}

export interface FoldedToast {
  title: string;
  /** B433: the session, under the title; null = none (a fold of several, the quota). */
  sub: string | null;
  body: string;
  /** The pane a click on the toast should bring up (the most urgent one), or null. */
  tabId: string | null;
  /** B433: the one project the toast is about (its "Quiet ... for 1 h"), or null. */
  project: { id: string; name: string } | null;
  /** B629: it waits for him (a question, a permission, an error): it may stay on screen. */
  needsYou: boolean;
}

/** Events that arrive within this window of the first one are sent as one toast. */
export const TOAST_FOLD_MS = 1500;

/** Most urgent first: a blocked session outranks an error, which outranks a finished turn. */
const URGENCY: AttentionEvent[] = ["decision", "error", "turn_done", "worker_done", "quota"];

const rank = (e: AttentionEvent) => URGENCY.indexOf(e);

/** One toast for everything one pane said in a fold window (B629: the folder keys by pane), or
 *  null for nothing. The quota event is window-wide: however many panes report it, it is said once,
 *  after the pane's own news when both are in one fold. */
export function foldToasts(items: ToastItem[]): FoldedToast | null {
  if (items.length === 0) return null;
  const quota = items.some((i) => i.event === "quota");
  const own = items.filter((i) => i.event !== "quota");
  if (own.length === 0) {
    return { title: "5-hour limit", sub: null, body: EVENT_BODY.quota, tabId: null, project: null, needsYou: false };
  }
  const head = own[0]!;
  const events = [...new Set(own.map((i) => i.event))].sort((a, b) => rank(a) - rank(b));
  const ask = own.find((i) => i.event === "decision" && i.ask)?.ask ?? null;
  const project = head.project ?? head.session;
  const first = toastText(events[0]!, { project, session: head.session, ask });
  return {
    title: first.title,
    sub: first.sub,
    body: [first.body, ...events.slice(1).map((e) => EVENT_BODY[e]), ...(quota ? [EVENT_BODY.quota] : [])].join(" · "),
    tabId: head.tabId,
    project: head.projectId ? { id: head.projectId, name: project } : null,
    needsYou: events.includes("decision") || events.includes("error"),
  };
}

export interface ToastFolderDeps {
  send: (toast: FoldedToast) => void;
  /** Is the launcher window focused right now? A fold is dropped when it is. */
  isFocused: () => boolean;
  schedule?: (fn: () => void, ms: number) => void;
  windowMs?: number;
  /** B433: the pane's ask now (a card can repaint, or open, inside the fold window). */
  resolveAsk?: (tabId: string) => AskText | null;
}

/** Collects toast items and sends one folded toast per pane per window (B629). */
export function createToastFolder(deps: ToastFolderDeps): { push: (item: ToastItem) => void } {
  const schedule = deps.schedule ?? ((fn, ms) => void setTimeout(fn, ms));
  const pending = new Map<string, ToastItem[]>();
  return {
    push(item) {
      const key = item.tabId ?? "";
      const open = pending.get(key);
      if (open) {
        open.push(item);
        return;
      }
      pending.set(key, [item]);
      schedule(() => {
        const resolve = deps.resolveAsk;
        const held = pending.get(key) ?? [];
        pending.delete(key);
        const items = resolve
          ? held.map((i) => (i.event === "decision" && i.words && i.tabId ? { ...i, ask: resolve(i.tabId) ?? i.ask ?? null } : i))
          : held;
        if (deps.isFocused()) return;
        const toast = foldToasts(items);
        if (toast) deps.send(toast);
      }, deps.windowMs ?? TOAST_FOLD_MS);
    },
  };
}

/** T1850: a toast click names a pane; bring it up if it still exists. Returns the tab to make
 *  active, or null to leave the layout as it is (the pane was closed since, or none was named). */
export function toastActivationTarget(tabIds: string[], tabId: string | null | undefined): string | null {
  return tabId && tabIds.includes(tabId) ? tabId : null;
}

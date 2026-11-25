// T1850 (owner s850): desktop toasts, redesigned. Several events inside a short window fold into
// ONE toast ("3 sessions need you") instead of a stack of them; the title names the session, the
// body says what happened; a click (Windows) brings the launcher up on the pane that matters most.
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
}

/** Events that arrive within this window of the first one are sent as one toast. */
export const TOAST_FOLD_MS = 1500;

/** Most urgent first: a blocked session outranks an error, which outranks a finished turn. */
const URGENCY: AttentionEvent[] = ["decision", "error", "turn_done", "worker_done", "quota"];

/** The short form of an event, inside a folded toast's body. */
const SHORT: Record<AttentionEvent, string> = {
  decision: "asks you",
  error: "error",
  turn_done: "finished",
  worker_done: "subagent finished",
  quota: EVENT_BODY.quota,
};

const rank = (e: AttentionEvent) => URGENCY.indexOf(e);

/** One toast for everything that happened in a fold window, or null for nothing. The quota event
 *  is window-wide: however many panes report it, it is said once. */
export function foldToasts(items: ToastItem[]): FoldedToast | null {
  if (items.length === 0) return null;
  const quota = items.some((i) => i.event === "quota");
  const bySession = new Map<
    string,
    { tabId: string | null; session: string; project: string; projectId: string | null; ask: AskText | null; events: AttentionEvent[] }
  >();
  for (const it of items) {
    if (it.event === "quota") continue;
    const key = it.tabId ?? it.session;
    const g = bySession.get(key) ?? {
      tabId: it.tabId,
      session: it.session,
      project: it.project ?? it.session,
      projectId: it.projectId ?? null,
      ask: null as AskText | null,
      events: [] as AttentionEvent[],
    };
    if (!g.events.includes(it.event)) g.events.push(it.event);
    if (it.event === "decision" && it.ask) g.ask = it.ask;
    bySession.set(key, g);
  }
  const groups = [...bySession.values()]
    .map((g) => ({ ...g, events: g.events.sort((a, b) => rank(a) - rank(b)) }))
    .sort((a, b) => rank(a.events[0]!) - rank(b.events[0]!));
  if (groups.length === 0) {
    return { title: "5-hour limit", sub: null, body: EVENT_BODY.quota, tabId: null, project: null };
  }
  const quotaTail = quota ? [EVENT_BODY.quota] : [];
  if (groups.length === 1) {
    const g = groups[0]!;
    const first = toastText(g.events[0]!, { project: g.project, session: g.session, ask: g.ask });
    return {
      title: first.title,
      sub: first.sub,
      body: [first.body, ...g.events.slice(1).map((e) => EVENT_BODY[e]), ...quotaTail].join(" · "),
      tabId: g.tabId,
      project: g.projectId ? { id: g.projectId, name: g.project } : null,
    };
  }
  // B433: a fold of several names each project (the session when two of one project fold).
  const projectCount = new Map<string, number>();
  for (const g of groups) projectCount.set(g.project, (projectCount.get(g.project) ?? 0) + 1);
  const who = (g: (typeof groups)[number]) => ((projectCount.get(g.project) ?? 0) > 1 && g.session !== g.project ? `${g.project} · ${g.session}` : g.project);
  const oneProject = projectCount.size === 1 && groups[0]!.projectId ? { id: groups[0]!.projectId, name: groups[0]!.project } : null;
  return {
    title: `${groups.length} sessions need you`,
    sub: null,
    body: [...groups.map((g) => `${who(g)}: ${g.events.map((e) => SHORT[e]).join(", ")}`), ...quotaTail].join(" · "),
    tabId: groups[0]!.tabId,
    project: oneProject,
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

/** Collects toast items and sends one folded toast per window. */
export function createToastFolder(deps: ToastFolderDeps): { push: (item: ToastItem) => void } {
  const schedule = deps.schedule ?? ((fn, ms) => void setTimeout(fn, ms));
  let pending: ToastItem[] = [];
  return {
    push(item) {
      pending.push(item);
      if (pending.length > 1) return;
      schedule(() => {
        const resolve = deps.resolveAsk;
        const items = resolve
          ? pending.map((i) => (i.event === "decision" && i.words && i.tabId ? { ...i, ask: resolve(i.tabId) ?? i.ask ?? null } : i))
          : pending;
        pending = [];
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

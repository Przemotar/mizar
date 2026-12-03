// B398 Stage 2 (docs/redesign/b398/SPEC.md): what makes the spend-rate store tick. `evaluate()` runs
// on a timer (once at start, then every 30 s) and shortly after new spend lands, never during a
// render; before each run the panes' background subagents are handed to the store
// (`noteSubagents`), and a newly fired alert is handed on once (Stage 3, `lib/spend-alert.ts`).
// The parts here are free of React so the timing and the hand-off are unit-testable.

import type { SpendAlert, SpendSnapshot } from "@/stores/spendRateStore";
import type { PaneActivity } from "@/stores/paneActivityStore";
import type { WorkOwner } from "@/lib/work-owner";

/** The timer's beat. The figures move by the minute; the alert's hold is 5 minutes. */
export const SPEND_EVAL_EVERY_MS = 30_000;
/** New spend (a statusline reading with a higher cost) is drawn this long after it lands. */
export const SPEND_EVAL_AFTER_INGEST_MS = 1_000;

/** Per Claude Code session uuid: the tab that shows it, its label and its working subagents. */
export interface SessionTabs {
  labels: Record<string, string>;
  tabIds: Record<string, string>;
  subagents: Record<string, number>;
  /** B453: the agent (project) the tab runs, by id and the name the sidebar shows. */
  agents: Record<string, { id: string; name: string }>;
  /** B651: the owner of a session no pane shows (its folder from the usage records); absent = none known. */
  ownerOf?: (sessionUuid: string, cwd: string | undefined) => WorkOwner | null;
}

interface TabLike {
  tabId: string;
  agentId?: string;
  label: string;
  sessionTitle?: string;
  session: { session_id: string } | null;
  kind?: "session" | "terminal" | "watch";
}

/** Pure: the tabs joined to session uuids (a terminal tile mirrors a session; it is not one);
 *  `agentLabels`: the sidebar's name per agent id (absent = the id). */
export function sessionTabs(
  tabs: readonly TabLike[],
  byTab: Record<string, PaneActivity | undefined>,
  agentLabels: Record<string, string> = {},
): SessionTabs {
  const out: SessionTabs = { labels: {}, tabIds: {}, subagents: {}, agents: {} };
  for (const t of tabs) {
    const uuid = t.session?.session_id;
    if (!uuid || t.kind === "terminal") continue;
    out.labels[uuid] = t.sessionTitle ?? t.label;
    out.tabIds[uuid] = t.tabId;
    out.subagents[uuid] = byTab[t.tabId]?.backgroundAgents ?? 0;
    if (t.agentId) out.agents[uuid] = { id: t.agentId, name: agentLabels[t.agentId] || t.agentId };
  }
  return out;
}

/** Pure: the snapshot with a tab's label where the reading named no session; B452: a session no
 *  pane shows is named by its project folder (B453: and marked outside); B453: each session shown
 *  in a pane carries its agent; B651: one no pane shows carries the agent that owns its work and
 *  its kind (a pane's is a conversation). */
export function withTabNames(
  snap: SpendSnapshot,
  labels: Record<string, string>,
  agents: SessionTabs["agents"] = {},
  ownerOf?: SessionTabs["ownerOf"],
): SpendSnapshot {
  type Top = SpendSnapshot["top"][number];
  const join = (t: Top): Top | null => {
    const agent = agents[t.sessionUuid];
    const label = labels[t.sessionUuid];
    const owner = !agent && !label && ownerOf ? ownerOf(t.sessionUuid, t.cwd) : null;
    const name = t.name ? null : label || t.project || null;
    const outside = !t.name && !label && !agent && (!!t.project || !!owner);
    if (!agent && !name && !owner) return null;
    const who = agent
      ? { agentId: agent.id, agentName: agent.name, kind: "conversation" as const }
      : owner
        ? { ...(owner.agentId ? { agentId: owner.agentId } : {}), agentName: owner.name, kind: owner.kind }
        : {};
    return { ...t, ...(name ? { name } : {}), ...who, ...(outside ? { outside: true } : {}) };
  };
  const joined = snap.top.map((t) => join(t));
  if (!joined.some(Boolean)) return snap;
  return { ...snap, top: snap.top.map((t, i) => joined[i] ?? t) };
}

export interface SpendDriverDeps {
  evaluate: (nowMs: number) => SpendSnapshot;
  noteSubagents: (sessionUuid: string, count: number) => void;
  lastAlert: () => SpendAlert | null;
  sessions: () => SessionTabs;
  onSnapshot: (snap: SpendSnapshot) => void;
  /** A newly fired alert, its name joined from the tab; `tabId` is the pane it is about, or null. */
  onAlert: (alert: SpendAlert, tabId: string | null) => void;
  /** Calls `cb` whenever new spend lands; returns the unsubscribe. */
  onSpend: (cb: () => void) => () => void;
  now?: () => number;
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (id: unknown) => void;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (id: unknown) => void;
}

/** Starts the beat; returns the stop. One evaluation runs at once (synchronously, at start). */
export function startSpendRateDriver(deps: SpendDriverDeps): () => void {
  const now = deps.now ?? Date.now;
  const every = deps.setInterval ?? ((fn, ms) => globalThis.setInterval(fn, ms));
  const stopEvery = deps.clearInterval ?? ((id) => globalThis.clearInterval(id as ReturnType<typeof setInterval>));
  const later = deps.setTimeout ?? ((fn, ms) => globalThis.setTimeout(fn, ms));
  const cancel = deps.clearTimeout ?? ((id) => globalThis.clearTimeout(id as ReturnType<typeof setTimeout>));
  let pending: unknown = null;
  let stopped = false;

  const tick = () => {
    if (stopped) return;
    const tabs = deps.sessions();
    for (const [uuid, n] of Object.entries(tabs.subagents)) deps.noteSubagents(uuid, n);
    const before = deps.lastAlert();
    const snap = deps.evaluate(now());
    const after = deps.lastAlert();
    deps.onSnapshot(withTabNames(snap, tabs.labels, tabs.agents, tabs.ownerOf));
    if (after && after !== before) {
      const uuid = after.sessionUuid;
      const name = after.name || (uuid ? tabs.labels[uuid] : undefined) || null;
      deps.onAlert({ ...after, name }, uuid ? tabs.tabIds[uuid] ?? null : null);
    }
  };

  const timer = every(tick, SPEND_EVAL_EVERY_MS);
  const unsubscribe = deps.onSpend(() => {
    if (pending !== null || stopped) return;
    pending = later(() => {
      pending = null;
      tick();
    }, SPEND_EVAL_AFTER_INGEST_MS);
  });
  tick();
  return () => {
    stopped = true;
    stopEvery(timer);
    if (pending !== null) cancel(pending);
    pending = null;
    unsubscribe();
  };
}

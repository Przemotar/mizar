// B129 (owner 2026-10-12, his sidebar screenshot): "maybe the left panel should be narrower, show
// the minimized sessions, and give value when it is actually active and switched on? I think herdr
// uses the side panel all the time." The open sessions as rows the sidebar can list - every pane,
// minimized ones included - with the same state the dock chips use (`dockChipState`), so a session
// reads the same here, in the dock and in its own header. herdr's lesson: the side panel answers
// "which one needs me". B155 review finding 7: the rows keep the GRID's order (as A4 draws them) -
// sorting by one state while labelling by another made rows jump and put a quiet seen turn on top;
// the state words say who waits (B217: the same words as the pane header, no amber).

import { tabInitials, inkOn } from "@/lib/agent-initials";
import { useSharedNow } from "@/lib/shared-clock";
import clsx from "clsx";
import { JoinedRows } from "@/lib/joined-rows";
import { isSessionTab, useTabsStore, type Tab } from "@/stores/tabsStore";
import { restoreFromDock } from "@/lib/dock-flight";
import { usePaneActivityStore, asksDecision, type PaneActivity } from "@/stores/paneActivityStore";
import { useCcStatusStore } from "@/stores/ccStatusStore";
import { useLoginStore } from "@/stores/loginStore";
import { dockChipState } from "@/lib/pane-dock";
import type { DockState } from "@/lib/pane-dock";
import { attentionState, rowLabel, SENDING, type AttentionState } from "@/lib/attention-state";
import { lastReplyAt, seenAt, usePaneSignalStore, useSeenVersionStore } from "@/stores/paneSignalStore";
import { useStatuslineFeedStore } from "@/stores/statuslineFeedStore";
import { lastRequestAt, useLastRequestStore } from "@/stores/lastRequestStore";
import { cacheLabel, cacheTitle, sessionCache, type SessionCache } from "@/lib/session-cache";
import { activityLine, activityText, type ActivityLine } from "@/lib/activity-line";
import { useActivityLineStore } from "@/stores/activityLineStore";
import { ActivityLineText } from "./ActivityLineText";

// B183 (19): the sessions that joined just now (lib/joined-rows.ts), told by the store itself so a
// list that mounts later (the sidebar shown, its overlay) never takes its rows for new ones.
export const joinedSessions = new JoinedRows();
useTabsStore.subscribe((s, prev) => {
  if (s.tabs !== prev.tabs) joinedSessions.note(prev.tabs.map((t) => t.tabId), s.tabs.map((t) => t.tabId), Date.now());
});

export interface SessionRow {
  tab: Tab;
  state: DockState;
  minimized: boolean;
  /** B155: the same attention state the pane header draws (question / your turn / working / subagent / error). */
  attention?: AttentionState;
  /** B377: the last message and whether the prompt cache is still warm. */
  cache?: SessionCache | null;
  /** B377: the clock the row was read at (the cache's words age with it). */
  now?: number;
  /** B437: the pane's activity record (the turn's start, its subagents) the activity line reads. */
  pane?: PaneActivity;
  /** B437: the second line, when the caller already knows it (a test); otherwise each row reads its
   *  own tab's facts from activityLineStore, so one tab's tool call re-renders one row. */
  activity?: ActivityLine | null;
}

export function useSessionRows(): SessionRow[] {
  const tabs = useTabsStore((s) => s.tabs);
  const byTab = usePaneActivityStore((s) => s.byTab);
  const menuOpenByTab = usePaneActivityStore((s) => s.menuOpenByTab);
  // B323: a read-only report (/usage) holds the screen but asks nothing.
  const reportOnlyByTab = usePaneActivityStore((s) => s.reportOnlyByTab);
  const ccBySession = useCcStatusStore((s) => s.bySession);
  const signedOutByTab = useLoginStore((s) => s.signedOutByTab); // B517
  const askByTab = useActivityLineStore((s) => s.byTab); // B585 (14): "permission", not "question"
  const cacheTtlByTab = usePaneSignalStore((s) => s.cacheTtlByTab);
  const readings = useStatuslineFeedStore((s) => s.bySession);
  const lastRequests = useLastRequestStore((s) => s.byKey); // B683: every model call, not only a turn's end
  // the state words age ("working" turns "your turn" a second after the last activity, the wait's
  // age grows), so the list re-reads on every tick of the clock the pane header reads (B155: the rows
  // must say what the pane header says; B220: one shared clock, so they never disagree at a turn's end).
  const now = useSharedNow();
  useSeenVersionStore((s) => s.v); // B241: a pick-up shows on the row at once
  return tabs
    .filter(isSessionTab)
    .map((tab) => {
      const sid = tab.session?.session_id ?? (tab.asleep ? tab.overrides.resume_uuid : undefined);
      const atLimit = Boolean(sid && ccBySession[sid]?.usageLimit);
      const asks = asksDecision({ menuOpenByTab, reportOnlyByTab }, tab.tabId);
      const attention = attentionState({
        status: tab.status,
        activity: byTab[tab.tabId],
        menuOpen: asks,
        asksPermission: askByTab[tab.tabId]?.ask?.kind === "allow",
        atLimit,
        signedOut: Boolean(signedOutByTab[tab.tabId]),
        seenAt: seenAt(tab.tabId),
        lastReplyAt: lastReplyAt(tab.tabId),
        now,
        ttlMs: cacheTtlByTab[tab.tabId],
      });
      return {
        tab,
        state: dockChipState(tab, byTab[tab.tabId], asks, atLimit, now),
        minimized: Boolean(tab.minimized),
        attention,
        cache: sessionCache({
          reading: sid ? readings[sid] : null,
          lastEndTurnTs: lastRequestAt(lastRequests, tab.tabId, sid),
          ttlMs: cacheTtlByTab[tab.tabId],
          now,
        }),
        now,
        pane: byTab[tab.tabId],
      };
    });
}

/** Focus a session's pane; a minimized one comes back to its slot first. */
export function focusSession(tab: Tab): void {
  // B183: a minimized one flies back from its dock chip (14); any other lands with the light (1)
  if (tab.minimized) restoreFromDock(tab.tabId);
  else useTabsStore.getState().landOn(tab.tabId);
}

/**
 * B155 (A4): one row per open session - badge, project, title, state. "ready" is silent; a minimized
 * one is dimmed and reads "minimized ↥" - a click brings it back to its slot. B217 (SPEC § 5): the
 * state is the header's words ("question · 2m", "your turn · 14m", "working 0:42",
 * "subagent 0:05 · you can write"); what waits for him wins over "minimized".
 * B377 (docs/redesign/b377/SPEC.md): a quiet row (B250 B21's "idle") says when its last message was
 * and whether the cache is warm - "18m · warm", "3h 05m · cold" - minimized or not (then with ↥).
 */
export function rowStateText(row: SessionRow): string {
  const a = row.attention;
  if (a && (a.why || a.kind === "error" || a.kind === "limit")) return rowLabel(a);
  if (a?.label === SENDING) return SENDING; // B853: nothing is seen or warm yet
  const quiet = !a || a.kind === "quiet";
  if (quiet && row.cache) return `${cacheLabel(row.cache, row.now ?? Date.now())}${row.minimized ? " ↥" : ""}`;
  if (row.minimized) return "minimized ↥";
  return a ? rowLabel(a) : "";
}

/** B371: a finished session he has already seen can be marked unread (it lights up again). */
export function canMarkUnread(row: SessionRow): boolean {
  return row.attention?.kind === "quiet" && row.attention.ageMs !== null;
}

/** B377: which cache tone the row's state words take (only where they are the cache's words). */
function rowCacheTone(row: SessionRow): SessionCache["kind"] | undefined {
  const a = row.attention;
  if (a && (a.why || a.kind === "error" || a.kind === "limit" || a.label === SENDING)) return undefined;
  return (!a || a.kind === "quiet") && row.cache ? row.cache.kind : undefined;
}

/** One Open sessions row. B437 review: it reads its own tab's activity facts, so a tool call in one
 *  session re-renders that row only, not the whole sidebar. B628: the Inbox (SessionInbox.tsx) gives
 *  it its click, its menu and its key (E settle). */
export function SessionRowButton({
  row,
  color,
  showAgent,
  testId,
  active,
  isNew,
  onMenu,
  onClick,
  onKey,
  lastLine,
  attached,
}: {
  row: SessionRow;
  color: (agentId: string) => string;
  showAgent: boolean;
  testId: string;
  active: boolean;
  isNew: boolean;
  /** The right-click menu (and Shift+F10 / the menu key), at a point; none = no menu. */
  onMenu?: (at: { x: number; y: number }) => void;
  onClick?: () => void;
  /** B628: a plain letter pressed on the focused row ("e"). */
  onKey?: (key: string, el: HTMLElement) => void;
  /** mizar-running-list (his pick 27.11, 4): the first line of the session's last message, shown
   *  as line 2 while nothing more current (the activity line) is. */
  lastLine?: string | null;
  /** his pick 27.11 (3): the filled dot - this window shows the session. */
  attached?: boolean;
}) {
  const { tab, state, minimized } = row;
  const facts = useActivityLineStore((s) => s.byTab[tab.tabId]);
  const act = row.activity !== undefined ? row.activity : activityLine(row.attention, row.pane, facts);
  const title = tab.sessionTitle ?? tab.label;
  const kind = row.attention?.kind ?? "quiet";
  const stateText = rowStateText(row);
  // his pick 27.11 (4): a row that waits or rests says what the session last wrote (done, or a
  // question); a working row keeps what it is doing now
  const busy = kind === "working";
  const showLast = !!lastLine && (!act || !busy);
  return (
    <button
      type="button"
      data-testid={testId}
      data-state={state}
      data-attention={kind}
      data-minimized={minimized ? "1" : "0"}
      data-act={act ? "1" : undefined}
      // B217 review: att-waits = something waits for him (a question, or his turn - a subagent
      // pane's too), one emphasis for all of them
      className={clsx("lc-sb-session", `is-${state}`, `att-${kind}`, row.attention?.why && "att-waits", row.attention?.why === "decision" && "att-question", active && "is-active", isNew && "lc-enter-rise", (act || showLast) && "has-act")}
      onClick={() => (onClick ? onClick() : focusSession(tab))}
      onContextMenu={(e) => {
        if (!onMenu) return;
        e.preventDefault();
        onMenu({ x: e.clientX, y: e.clientY });
      }}
      onKeyDown={(e) => {
        if (onMenu && (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey))) {
          e.preventDefault();
          const r = e.currentTarget.getBoundingClientRect();
          onMenu({ x: r.left + 24, y: r.bottom });
          return;
        }
        if (!onKey || e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1) return;
        const k = e.key.toLowerCase();
        if (k !== "e") return;
        e.preventDefault();
        onKey(k, e.currentTarget);
      }}
      title={`${tab.label} · ${title}${row.attention?.title ? `\n${row.attention.title}` : ""}${act ? `\n${activityText(act)}` : ""}${row.cache ? `\n${cacheTitle(row.cache, row.now ?? Date.now())}` : ""}${minimized ? "\nMinimized - click to bring it back" : ""}`}
    >
      {/* B437: line 1 is the row as it always was; line 2 (only while it matters) what it does or asks */}
      <span className="lc-sb-session-l1">
        {/* B134: the same initials as on the pane, so the panel row and the pane match at a glance */}
        <span className="lc-agent-badge is-small" aria-hidden style={{ background: color(tab.agentId), color: inkOn(color(tab.agentId)) }}>
          {tabInitials(tab)}
        </span>
        {/* a session with no title of its own is named once, not "alpha / alpha" */}
        {showAgent && <span className="lc-sb-session-agent">{tab.label}</span>}
        <span className="lc-sb-session-title">{title !== tab.label || !showAgent ? title : ""}</span>
        {stateText && (
          <span className="lc-sb-session-state" data-testid="sidebar-session-state" data-cache={rowCacheTone(row)}>
            {stateText}
          </span>
        )}
      </span>
      {act && !showLast && <ActivityLineText line={act} className="lc-sb-session-act" testId="sidebar-session-act" />}
      {showLast && (
        <span className="lc-sb-session-act lc-detached-l2" data-testid="sidebar-session-last">
          {attached && <span className="lc-sb-dot is-on" aria-hidden />}
          <span className="last">{lastLine}</span>
        </span>
      )}
    </button>
  );
}

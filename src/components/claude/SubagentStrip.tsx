// T1784: ONE subagent panel, the launcher's own: the parent transcript's dispatches
// (lib/subagent-list) merged with the subagent files CC writes on disk (lib/subagent-view), through
// lib/subagent-panel. It replaced three shapes that took turns mid-run (CC's own agents strip, the
// transcript tray, the disk preview). CC's strip is read for ONE fact - which agent types it sees
// running - and never draws, drops or re-labels a row.
//
// T1736: every row is a DOOR to that subagent's own transcript (SubagentViewerOverlay), and a
// per-row button opens it in its own window (`lib/subagent-view.ts` measured which file).

import { Chip } from "../ui/Chip";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { motionEnabled } from "@/lib/motion";

/** B183 (6): how long a stopped row keeps its fading sweep (the fade is 120 ms; the margin covers
 *  the renders right after the stop). */
const SWEEP_END_MS = 400;
import { FoldCaret } from "@/components/ui/icons";
import { useLiveChange, type LiveChange } from "@/lib/use-live-change";
import type { RenderedMessage } from "@/lib/claude-session";
import {
  deriveActiveSubagents,
  finishedAgentReports,
  mergeAgentReports,
  type AgentReport,
} from "@/lib/subagent-list";
import { ccAgentDefinitions, emitEvent, listenEvent, subagentUsage, type SubagentUsage } from "@/lib/tauri";
import { parseAgentDefinition } from "@/lib/agent-definitions";
import { usePtyAgentsStore } from "@/stores/ptyAgentsStore";
import { useMessageStyleStore } from "@/stores/messageStyleStore";
import { useSubagentViewStore } from "@/stores/subagentViewStore";
import { useSubagentPanelStore } from "@/stores/subagentPanelStore";
import {
  listSubagents,
  subagentStateEvent,
  subagentStateFromReport,
  SUBAGENT_STATE_REQUEST_EVENT,
  type SubagentEntry,
  type SubagentState,
} from "@/lib/subagent-view";
import { openSubagentWindow } from "@/lib/subagent-window";
import {
  DOT_GLYPH,
  DOT_TITLE,
  DONE_GROUP_LABEL,
  doneGroupFor,
  unknownTitle,
  type DoneGroup,
  activityColumn,
  formatElapsedClock,
  modelFamily,
  dotIsRunning,
  effortMark,
} from "@/lib/subagent-row";
import { formatTokensCompact } from "@/lib/statusline-bridge";
import { sortDiskAgents } from "@/lib/subagent-disk-state";
import { closedDispatchReports, mergePanelEntries, panelCounts, rowElapsedMs, panelDot, panelWake, stripLiveTypes } from "@/lib/subagent-panel";
import { effortColumn, type PaneEffortSource } from "@/lib/subagent-effort";
import { latestCardsByAgent, rowTitle as resolveRowTitle } from "@/lib/agent-cards";
import { wokenAgents, wakeTitle, type Wake } from "@/lib/agent-wake";
import type { RestoredAgent } from "@/lib/tauri";
import { useWorkerReportStore } from "@/stores/workerReportStore";
import { SubagentViewerOverlay, type SubagentTarget } from "@/components/claude/SubagentViewer";
import { lockSweepPhase } from "@/lib/sweep-phase";
import { onSessionChange } from "@/lib/session-change";
import { traceTrayToggle } from "@/lib/tray-jitter-trace";
import type { MouseEvent } from "react";

/**
 * T1736: the `subagents/` dir's view of this session, one entry per dispatched agent. Perf A: read
 * when the panel mounts and when the session's files change (a subagent's transcript or meta is
 * written), never on a clock. Empty = none dispatched, not an error.
 */
function useSubagentEntries(sessionId: string | undefined, active: boolean): SubagentEntry[] {
  const [entries, setEntries] = useState<SubagentEntry[]>([]);
  useEffect(() => {
    if (!sessionId || !active) return;
    let cancelled = false;
    // R05: one call in flight (a slow disk must not stack polls); re-render only on a real change.
    let inFlight = false;
    // a change while a read is out reads once more after it (its write may have come after the read)
    let again = false;
    let last = "";
    const poll = () => {
      if (inFlight) {
        again = true;
        return;
      }
      inFlight = true;
      again = false;
      void listSubagents(sessionId)
        .then((rows) => {
          // T1746: this poll runs for EVERY pane and meets stubs and half-initialised backends; a
          // non-array answer is "no rows".
          const next = Array.isArray(rows) ? rows : [];
          const sig = JSON.stringify(next);
          if (!cancelled && sig !== last) {
            last = sig;
            setEntries(next);
          }
        })
        .catch(() => {}) // no dir yet is Ok([]) in Rust; a real error stays silent, never faked
        .finally(() => {
          inFlight = false;
          if (again && !cancelled) poll();
        });
    };
    poll();
    // Perf A: a change held while the window is hidden is read once when it shows.
    const stop = onSessionChange(sessionId, poll, { subagentsOnly: true, minGapMs: 3000 });
    return () => {
      cancelled = true;
      stop();
    };
  }, [sessionId, active]);
  return entries;
}

/**
 * T1873: agent type -> the `effort:` its definition file declares (project, then user): what a
 * subagent runs with before its transcript has a call. Read once per working dir, only with rows;
 * a missing dir or an error = no definitions.
 */
function useDefinitionEfforts(workingDir: string | undefined, active: boolean): Map<string, string> {
  const [efforts, setEfforts] = useState<Map<string, string>>(() => new Map());
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    void ccAgentDefinitions(workingDir ?? null)
      .then((files) => {
        if (cancelled || !Array.isArray(files)) return;
        const m = new Map<string, string>();
        // Project files first: the more specific definition wins.
        const ordered = [...files].sort((a, b) => (a.scope === "project" ? 0 : 1) - (b.scope === "project" ? 0 : 1));
        for (const f of ordered) {
          const d = parseAgentDefinition(f.raw, f.file_name.replace(/\.md$/i, ""));
          if (d.effort && !m.has(d.name)) m.set(d.name, d.effort);
        }
        setEfforts(m);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [workingDir, active]);
  return efforts;
}

export function SubagentStrip({
  onRunningChange,
  messages,
  sessionId,
  paneEffort,
  paneModel,
  paneEffortSource,
  restoredReports,
  restoredClosedDispatches,
  restoredAgents,
  workingDir,
  tabId,
}: {
  /** B135: how many subagents run now, for the pane's waiting state. */
  onRunningChange?: (n: number) => void;
  messages: RenderedMessage[];
  /** parent session id — needed to resolve each subagent's transcript for live tokens (stage 2). */
  sessionId?: string;
  /** T1873: the pane's project dir (its agent definitions). */
  workingDir?: string;
  /** B479: the pane's tab, so its header chip counts the open subagent's changes. */
  tabId?: string;
  /** the pane's effort — subagents inherit it (the Agent tool carries none), marked "(inherited)". */
  paneEffort?: string;
  /** B100: the session's model - what a subagent runs on when its dispatch named none. */
  paneModel?: string;
  /** L12: where that effort came from (the operator's override, or a RESUMED session's transcript). */
  paneEffortSource?: PaneEffortSource;
  /** L12: agents dispatched before a resume boundary, with the latest card sent to each (the
   *  rendered window cannot see them). */
  restoredAgents?: RestoredAgent[];
  /** s837 point 19: completion records from the session's FULL history on resume; the rendered
   *  window (newest 150) misses earlier reports, and the tray ticked a clock for a finished worker. */
  restoredReports?: Map<string, AgentReport>;
  /** s837: dispatch ids the full history reports as closed (their notifications may be outside the
   *  rendered window). */
  restoredClosedDispatches?: Set<string>;
}) {
  const live = useMemo(
    () =>
      deriveActiveSubagents(messages).filter((s) => !restoredClosedDispatches?.has(s.id)),
    [messages, restoredClosedDispatches],
  );
  // s835: which agents filed a report, and how it went - the only source that KNOWS one is done.
  const notified = useMemo(
    // The rendered window wins where both know an agent (it is the newer record); the restored
    // history fills in every agent that reported before the window starts.
    () => mergeAgentReports(restoredReports, finishedAgentReports(messages)),
    [messages, restoredReports],
  );
  // T1850: the newest report that a subagent FINISHED (or failed): the "worker done" sound and
  // toast. A stopped agent is not news. The pane decides what is new.
  useEffect(() => {
    if (!sessionId) return;
    let latest = 0;
    notified.forEach((r) => {
      if (r.outcome !== "stopped" && r.atMs > latest) latest = r.atMs;
    });
    if (latest > 0) useWorkerReportStore.getState().publish(sessionId, latest);
  }, [sessionId, notified]);
  // T1784: CC's own strip draws nothing; it only says which agent TYPES CC sees running, and that
  // only upgrades a dot the transcript cannot speak for yet (`stripLiveTypes`).
  const tui = usePtyAgentsStore((s) => (sessionId ? s.bySession[sessionId] : undefined));
  const liveTypes = useMemo(() => stripLiveTypes(tui), [tui]);
  // Tick so the fold's counts age while there are rows (no idle timer). T1858: rows = subagent FILES
  // as well as open dispatches, else a quiet agent never aged out of "running". (Effect below.)
  const [now, setNow] = useState(() => Date.now());

  // T1736: which subagent the pane shows instead of the conversation (`null` = the conversation).
  // T1770: a per-session store, so the COMPOSER refuses a typed message while one is on screen.
  // `setViewing(null)` leaves the view.
  const viewing = useSubagentViewStore((st) => (sessionId ? st.viewing[sessionId] ?? null : null));
  const enterView = useSubagentViewStore((st) => st.enter);
  const leaveView = useSubagentViewStore((st) => st.leave);
  const setViewing = useCallback(
    (t: SubagentTarget | null) => {
      if (!sessionId) return;
      if (t) enterView(sessionId, t);
      else leaveView(sessionId);
    },
    [sessionId, enterView, leaveView],
  );
  // T1829: the fold is remembered PER PANE; a pane never folded follows the app-wide default (T1769).
  const defaultCollapsed = useMessageStyleStore((st) => st.subagentsCollapsed);
  const paneCollapsed = useSubagentPanelStore((st) =>
    sessionId ? st.collapsedBySession[sessionId] : undefined,
  );
  // B525 (the maintainer's pick S1): one drawer under the row - an open task list folds this panel (not stored).
  const tasksOpen = useSubagentPanelStore((st) => (sessionId ? st.tasksOpenBySession[sessionId] === true : false));
  const collapsed = (paneCollapsed ?? defaultCollapsed) || tasksOpen;
  const setPaneCollapsed = useSubagentPanelStore((st) => st.setCollapsed);
  // B127: the "row" layout can fold the panel without a stored choice; the toggle flips what he sees.
  let shownFolded = collapsed;
  const toggleCollapsed = (e?: MouseEvent<HTMLElement>) => {
    traceTrayToggle(e?.currentTarget, shownFolded ? "subagents show" : "subagents hide"); // B543
    if (sessionId && shownFolded && tasksOpen) useSubagentPanelStore.getState().setTasksOpen(sessionId, false);
    if (sessionId) setPaneCollapsed(sessionId, !shownFolded);
    else useMessageStyleStore.getState().toggleSubagentsCollapsed();
  };
  // T1746: polled unconditionally - a PREVIEWED session (running in a terminal, every dispatch
  // with a result) could never meet the old gate, and its transcripts on disk lit nothing.
  const entries = useSubagentEntries(sessionId, true);
  // B585 (4): a synchronous dispatch's result ends its row too (it files no notification); the
  // notifications win where both speak. No "worker done" toast for it: that stays on `notified`.
  const reports = useMemo(
    () => mergeAgentReports(closedDispatchReports(messages, entries), notified),
    [messages, entries, notified],
  );
  const hasRows = live.length > 0 || entries.length > 0;
  useEffect(() => {
    if (!hasRows) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [hasRows]);
  // L12: the row's title is the LATEST CARD sent to that agent (a woken worker is on its next card);
  // the rendered window's SendMessage calls win, the resume-state scan fills in older ones.
  const cardsByAgent = useMemo(() => latestCardsByAgent(messages), [messages]);
  // T1765: reported agents that were WOKEN again (wake-don't-respawn).
  const woken = useMemo(() => wokenAgents(messages), [messages]);
  // T1765: reports from the RESTORED history, the only ones the transcript-growth signal may speak for.
  const restoredReportIds = useMemo(
    () => new Set(restoredReports ? [...restoredReports.keys()] : []),
    [restoredReports],
  );
  // dispatch tool_use id -> agent id, for both sources (the strip keys its rows by tool_use id).
  const agentIdByToolUse = useMemo(() => {
    const m = new Map<string, string>();
    for (const e of restoredAgents ?? []) if (e.tool_use_id) m.set(e.tool_use_id, e.agent_id);
    return m;
  }, [restoredAgents]);
  const restoredCardByAgent = useMemo(() => {
    const m = new Map<string, string>();
    for (const e of restoredAgents ?? []) if (e.latest_card) m.set(e.agent_id, e.latest_card);
    return m;
  }, [restoredAgents]);
  /** The title this row should carry — card first, spawn description second. */
  const titleFor = (toolUseId: string, fallback: string): string => {
    const agentId = agentIdByToolUse.get(toolUseId) ?? toolUseId;
    return resolveRowTitle(fallback, cardsByAgent.get(agentId), restoredCardByAgent.get(agentId)).title;
  };
  // T1784: the panel's rows - every subagent file plus each live dispatch with no file yet (`lib/subagent-panel`).
  const merged = useMemo(() => mergePanelEntries(entries, live), [entries, live]);
  // B95: dispatch tool_use id -> the effort the Agent call asked for.
  const dispatchEffort = useMemo(() => new Map(live.filter((s) => s.effort).map((s) => [s.id, s.effort!])), [live]);
  const definitionEfforts = useDefinitionEfforts(workingDir, merged.length > 0);

  // Audit M11: ONE status per subagent (a woken agent runs again, T1765), read by the viewer, its
  // window and the report card.
  const stateOf = useCallback(
    (agentId: string): SubagentState =>
      woken.has(agentId) ? "running" : subagentStateFromReport(reports.get(agentId)?.status),
    [reports, woken],
  );
  // The detached viewer lives in another webview and cannot read these messages: announce each
  // change, and answer a window that asks when it opens.
  const announced = useRef(new Map<string, SubagentState>());
  const stateOfRef = useRef(stateOf);
  stateOfRef.current = stateOf;
  useEffect(() => {
    const changed: Array<[string, SubagentState]> = [];
    for (const id of new Set([...reports.keys(), ...woken.keys()])) {
      const st = stateOf(id);
      if (announced.current.get(id) !== st) {
        announced.current.set(id, st);
        changed.push([id, st]);
      }
    }
    if (!changed.length) return;
    // Outside Tauri (tests, a browser preview) there is no event bus: nothing to announce to.
    for (const [id, state] of changed) emitEvent(subagentStateEvent(id), { state }).catch(() => {});
  }, [reports, woken, stateOf]);
  useEffect(() => {
    if (!sessionId) return;
    return listenEvent<{ parentSessionId?: string; agentId?: string }>(
      SUBAGENT_STATE_REQUEST_EVENT,
      (payload) => {
        const { parentSessionId, agentId } = payload ?? {};
        if (parentSessionId !== sessionId || !agentId) return;
        emitEvent(subagentStateEvent(agentId), { state: stateOfRef.current(agentId) }).catch(() => {});
      },
      () => {},
    );
  }, [sessionId]);

  const overlay =
    viewing && sessionId ? (
      <SubagentViewerOverlay
        target={{ ...viewing, state: stateOf(viewing.agentId) }}
        onClose={() => setViewing(null)}
        changesPane={tabId ? { tabId, cwd: workingDir } : undefined}
        onOpenWindow={() => {
          void openSubagentWindow(sessionId, viewing.agentId, viewing.title, stateOf(viewing.agentId)).catch(
            () => {},
          );
        }}
      />
    ) : null;

  // T1769: "SUBAGENTS · 1 running · 6 done ▸", folded and remembered. T1784 / T1858: counted over the
  // ONE merged list by the dots' own rule (`panelCounts`), so the fold line and the rows agree.
  const { running: runningCount, done: doneCount } = panelCounts(merged, {
    reports,
    woken,
    restoredReportIds,
    liveTypes,
    now,
  });
  // T1829: the WHOLE header row is the toggle ("Hide" / "Show", the counts as chips); collapsed, the
  // panel is that row. T1873: with nothing running a × hides it for this pane; a subagent not among
  // the hidden ids brings it back, and while one runs there is no ×.
  useEffect(() => {
    onRunningChange?.(runningCount);
  }, [runningCount, onRunningChange]);
  const hiddenIds = useSubagentPanelStore((st) => (sessionId ? st.hiddenBySession[sessionId] : undefined));
  const hidePanel = useSubagentPanelStore((st) => st.hide);
  // B226 (owner pick A, 2026-10-18): expanded, the "N done" chip is the done list's toggle - a button
  // of its own beside the header button (a button cannot hold one) - and the List row is gone.
  const finish = useSubagentFinish(runningCount, doneCount);
  const header = (expanded: boolean, running = runningCount, done = doneCount, doneList?: DoneListToggle) => (
    <div className="lc-subagents-headrow">
      <SubagentsHeader expanded={expanded} running={running} done={done} onToggle={toggleCollapsed} doneList={doneList} finish={finish} />
      <span className="lc-subagents-fill" aria-hidden onClick={toggleCollapsed} />
      {running === 0 && sessionId && (
        <button
          type="button"
          className="lc-subagents-close"
          data-testid="subagents-close"
          aria-label="Hide"
          title="Hide"
          onClick={() => hidePanel(sessionId, merged.map((e) => e.agent_id))}
        >
          <X size={14} aria-hidden />
        </button>
      )}
    </div>
  );

  // T1873: a session that started no subagent shows no strip.
  if (!sessionId || merged.length === 0) return overlay;
  const hidden =
    hiddenIds !== undefined && runningCount === 0 && merged.every((e) => hiddenIds.includes(e.agent_id));
  if (hidden) return overlay;
  // B127: a pane never folded or opened by hand folds itself while nothing runs.
  shownFolded = collapsed || (paneCollapsed === undefined && runningCount === 0);
  if (shownFolded) {
    return (
      <>
        {overlay}
        <div className="lc-subagents-collapsed" data-testid="subagent-strip-collapsed">
          {header(false)}
        </div>
      </>
    );
  }

  // T1784: ONE panel, the launcher's rows; CC's strip only says which ones it sees running.
  return (
    <>
      {overlay}
      <div className="lc-subagents-panel">
        {/* Expanded, the header's counts come from the rows' own dots (AgentsPanel holds the usage
            poll that decides them), so the header and the rows under it cannot disagree. */}
        <AgentsPanel
          header={(running, done, doneList) => header(true, running, done, doneList)}
          entries={merged}
          sessionId={sessionId}
          onEnter={setViewing}
          reports={reports}
          woken={woken}
          restoredReportIds={restoredReportIds}
          paneEffort={paneEffort}
          paneModel={paneModel}
          paneEffortSource={paneEffortSource}
          liveTypes={liveTypes}
          titleFor={titleFor}
          definitionEfforts={definitionEfforts}
          dispatchEfforts={dispatchEffort}
        />
      </div>
    </>
  );
}

/**
 * T1829: the panel's header, and collapsed the whole panel: one `<button>` (≥ 24 px, hover, focus
 * ring), words that say what a click does, and the counts as chips in the dock's language (T1828).
 */
/**
 * B183 (9): a live running -> done - the done count rose as the running count fell while the strip
 * was showing. The strip (which outlives a fold / unfold, and the B127 self-fold when the last one
 * ends) asks this, so the header that is drawn next pops the chip's mark (240 ms) and cross-fades
 * the count; a mount or a resumed session with finished subagents plays nothing.
 */
export function useSubagentFinish(running: number, done: number): LiveChange {
  return useLiveChange(`${running}|${done}`, (was, now) => {
    const [r0, d0] = was.split("|").map(Number);
    const [r1, d1] = now.split("|").map(Number);
    return d1 > d0 && r1 < r0;
  });
}

const STILL: LiveChange = { stamp: 0, live: false };

export function SubagentsHeader({
  expanded,
  running,
  done,
  onToggle,
  doneList,
  finish = STILL,
}: {
  expanded: boolean;
  running: number;
  done: number;
  onToggle: (e?: MouseEvent<HTMLElement>) => void;
  doneList?: DoneListToggle;
  finish?: LiveChange;
}) {
  const doneChip = (
    <Chip
      key={finish.stamp}
      variant="status"
      dot="done"
      className={finish.live ? "lc-chip--count lc-b183-done-live" : "lc-chip--count"}
      data-testid="subagents-count-done"
    >
      <span className={finish.live ? "lc-b183-fade" : undefined}>{done}</span> done
      {doneList && <FoldCaret open={doneList.open} />}
    </Chip>
  );
  return (
    <>
    <button
      type="button"
      data-testid="subagents-fold"
      aria-expanded={expanded}
      data-expanded={expanded ? "true" : "false"}
      onClick={onToggle}
      className="lc-subagents-head"
      // B416 (report 2026-11-01-1749): folded with work running, the line carries the working
      // header's sweep (shell.css), so a busy panel reads as busy without opening it
      data-working={!expanded && running > 0 ? "true" : undefined}
      title={
        expanded
          ? "Hide the subagents panel (it folds to this one line; the counts stay)"
          : `${running} subagent(s) working now, ${done} dispatched earlier in this session. Click to show the panel.`
      }
    >
      {!expanded && running > 0 && <span className="lc-subagents-head-sweep" aria-hidden data-testid="subagents-head-sweep" />}
      <span className="lc-subagents-head-toggle" aria-hidden>
        <FoldCaret open={expanded} /> {expanded ? "Hide" : "Show"}
      </span>
      <span className="lc-subagents-head-title">Subagents</span>
      {/* L004 finding 7: the shared status Chip. T1841: a dot in both, so the two line up. */}
      {/* B585 (24b), QA5 C31: "0 running" beside "2 done" said nothing - a zero count is not shown */}
      {running > 0 && (
        <Chip variant="status" dot="working" active className="lc-chip--count" data-testid="subagents-count-running">
          {running} running
        </Chip>
      )}
      {!doneList && doneChip}
    </button>
    {doneList && done > 0 && (
      <button
        type="button"
        className="lc-subagents-done-toggle"
        data-testid="panel-agents-finished-fold"
        aria-expanded={doneList.open}
        onClick={doneList.onToggle}
        title={doneList.detail}
      >
        {doneChip}
      </button>
    )}
    </>
  );
}

/** B226: the done list's toggle, handed from the panel (which owns it) to the header row. */
export interface DoneListToggle {
  open: boolean;
  onToggle: () => void;
  /** per-group counts, for the tooltip ("5 finished · 3 unknown") */
  detail: string;
}

/**
 * T1784: THE subagent panel, one shape in every state. `entries` is the merged list
 * (`lib/subagent-panel`), so a row keeps its place and look from dispatch to report. CC's agents
 * strip contributes ONE fact, `liveTypes`, which may only upgrade a dot.
 */
/** Why a row is not a door: CC has written no transcript for it yet (s829). */
const NO_DOOR_REASON =
  "This dispatch could not be matched to a subagent transcript yet - Claude Code writes the file about a second after the dispatch. There is nothing to show, so the door stays shut rather than opening an empty view.";

function AgentsPanel({
  entries,
  sessionId,
  onEnter,
  reports,
  woken,
  restoredReportIds,
  paneEffort,
  paneModel,
  paneEffortSource,
  liveTypes,
  titleFor,
  header,
  definitionEfforts,
  dispatchEfforts,
}: {
  /** T1873: agent type -> the effort its definition declares (before its first call). */
  definitionEfforts?: Map<string, string>;
  /** B95: dispatch tool_use id -> the effort the Agent call asked for (CC 2.1.292). */
  dispatchEfforts?: Map<string, string>;
  entries: SubagentEntry[];
  sessionId: string;
  onEnter: (t: SubagentTarget) => void;
  /** s835: agent id -> the report it filed, from the parent transcript's task-notifications. */
  reports: Map<string, AgentReport>;
  /** T1765: agent id -> the message that woke it AFTER that report, when there was one. */
  woken?: Map<string, Wake>;
  /** T1765: agents whose report came from the RESTORED history (before a resume boundary). */
  restoredReportIds?: Set<string>;
  /** B100: the session's model. */
  paneModel?: string;
  paneEffort?: string;
  /** L12: how the pane knows its effort, for the tooltip. */
  paneEffortSource?: PaneEffortSource;
  /** T1784: the agent TYPES Claude Code's screen lists as running - liveness, nothing else. */
  liveTypes?: Set<string>;
  /** L12: the latest card sent to this agent, when the transcript shows one. */
  titleFor?: (toolUseId: string, fallback: string) => string;
  /** T1829: the panel's header row, given the counts this panel's dots decide. */
  header?: (running: number, done: number, doneList?: DoneListToggle) => ReactNode;
}) {
  const all = sortDiskAgents(entries);
  // s835 / s836 point K: finished agents are marked (the PARENT transcript knows) and every row not
  // running - finished, stopped, unknown - goes into one labelled fold line; with nothing running
  // the tray is that line.
  const [showFinished, setShowFinished] = useState(false);
  // s835: the disk rows show model and tokens too (every assistant line carries the model); same
  // poll, only while on screen.
  const [usage, setUsage] = useState<Record<string, SubagentUsage | null>>({});
  const [now, setNow] = useState(() => Date.now());
  // Perf A (his machine 28.11, after the restart: subagent_usage 1.2 calls/s, every row on every
  // change): a row's usage is read again only when its subagent wrote since the last read (its
  // `last_activity_ms`, from the list read on change). A finished row is read once.
  const activityKey = all.map((e) => `${e.tool_use_id ?? ""}:${e.last_activity_ms ?? ""}`).join(",");
  const usageReadAt = useRef<Record<string, number | null>>({});
  const usageSig = useRef<Record<string, string>>({});
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    usageReadAt.current = {};
    usageSig.current = {};
  }, [sessionId]);
  useEffect(() => {
    for (const e of all) {
      const id = e.tool_use_id;
      if (!id) continue;
      const act = e.last_activity_ms ?? null;
      if (id in usageReadAt.current && usageReadAt.current[id] === act) continue;
      usageReadAt.current[id] = act;
      void subagentUsage(sessionId, id)
        .then((u) => {
          // R05: re-render a row only when its usage changed
          const sig = JSON.stringify(u);
          if (mounted.current && sig !== usageSig.current[id]) {
            usageSig.current[id] = sig;
            setUsage((prev) => ({ ...prev, [id]: u }));
          }
        })
        .catch(() => {}); // a missing transcript is Ok(None) — never a fake number
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, activityKey]);
  // s836 point 10: the elapsed counter ticks every second, while there are rows.
  const hasRows = all.length > 0;
  useEffect(() => {
    if (!hasRows) return;
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(tick);
  }, [hasRows]);
  // s836 point E: `running` is positive evidence (a transcript write inside the stale window);
  // other silence counts as stopped / unknown. T1765 / T1858: the wake and the dot are the SHARED
  // rules (`lib/subagent-panel`); this panel only adds its fresher usage poll.
  const dotCtx = {
    reports,
    woken,
    restoredReportIds,
    liveTypes,
    lastActivityByToolUse: Object.fromEntries(
      Object.entries(usage).map(([id, u]) => [id, u?.last_activity_ms ?? null]),
    ),
    now,
  };
  const wakeFor = (e: SubagentEntry) => panelWake(e, dotCtx);
  const dotFor = (e: SubagentEntry) => panelDot(e, dotCtx);
  // s836 point K: a row is LIVE only while its dot claims work; the rest go to the fold.
  const rows = all.filter((e) => doneGroupFor(dotFor(e)) === null);
  const done = all.filter((e) => doneGroupFor(dotFor(e)) !== null);
  const groups: Array<{ group: DoneGroup; entries: SubagentEntry[] }> = (
    ["finished", "stopped", "unknown"] as DoneGroup[]
  )
    .map((group) => ({ group, entries: done.filter((e) => doneGroupFor(dotFor(e)) === group) }))
    .filter((g) => g.entries.length > 0);
  const runningCount = rows.filter((e) => dotIsRunning(dotFor(e))).length;
  // B183 (6): a row whose work stopped since the last render fades its sweep out (120 ms) instead
  // of cutting it; only a live stop (the first render records, it never stamps).
  const wasRunningRef = useRef<Set<string> | null>(null);
  const sweepEndRef = useRef(new Map<string, number>());
  const renderedAt = Date.now();
  const runningIds = new Set(all.filter((e) => dotIsRunning(dotFor(e))).map((e) => e.agent_id));
  if (wasRunningRef.current && motionEnabled()) {
    for (const id of wasRunningRef.current) if (!runningIds.has(id)) sweepEndRef.current.set(id, renderedAt);
  }
  wasRunningRef.current = runningIds;
  for (const [id, at] of sweepEndRef.current) if (renderedAt - at > SWEEP_END_MS || runningIds.has(id)) sweepEndRef.current.delete(id);
  const sweepEnding = (id: string) => sweepEndRef.current.has(id);

  // R53: the KIND tells rows apart: one width for every row (the longest, 11-20ch), so columns line
  // up; "what it is doing" gives way.
  const kindCh = Math.min(20, Math.max(11, ...all.map((e) => (e.agent_type ?? "agent").length)));
  const renderRow = (e: SubagentEntry) => {
    // s836 points P + Q: a CSS GRID with fixed columns (an ellipsised description made them wander),
    // in his order: dot, KIND, model + effort, what it does, clock, tokens, icons. The task
    // description lives in the row's tooltip and the report card.
    const report = reports.get(e.agent_id);
    const wake = wakeFor(e);
    // T1765: a woken row is not finished, whatever its (older) report says.
    const finished = !wake && (report?.outcome === "finished" || (!report && dotFor(e) === "finished"));
    const fallbackTitle = e.description ?? e.agent_id;
    // L12: the title is the LATEST CARD sent to the agent when the transcript shows one.
    const title =
      wake?.title ??
      (e.tool_use_id && titleFor ? titleFor(e.tool_use_id, fallbackTitle) : fallbackTitle);
    const kind = e.agent_type ?? "agent";
    // The door opens only with a transcript to show (s829).
    const canEnter = e.has_transcript;
    const u = e.tool_use_id ? usage[e.tool_use_id] : null;
    const modelId = u?.model ?? e.model;
    const lastActivity = u?.last_activity_ms ?? e.last_activity_ms ?? null;
    const dot = dotFor(e);
    const family = modelFamily(modelId);
    // B100: no model named or measured - it runs on the session's; nothing shown if that is unknown too.
    const modelText = family ?? modelFamily(paneModel) ?? "";
    // s836 point G: the child's OWN effort (MEASURED to exist in its transcript), else the pane's,
    // marked inherited in the tooltip.
    const definitionEffort = definitionEfforts?.get(kind) ?? null;
    const asked = e.tool_use_id ? (dispatchEfforts?.get(e.tool_use_id) ?? null) : null;
    const effort = effortMark(u?.effort, paneEffort, definitionEffort, asked);
    const activity = activityColumn({
      finished,
      lastAction: u?.last_action,
      lastLine: e.last_line,
      toolCalls: u?.tool_calls,
      wokenBy: wake?.source ?? null,
    });
    // Elapsed: since the agent's FIRST write, to the second. For a finished agent it is the run's
    // duration (first write -> the moment the report was filed), also to the second.
    // s836 point E: a stale row's clock STOPS at its last write (a ticking clock claims liveness).
    // T1765: a woken worker counts from the MESSAGE that woke it (or the write proving it alive).
    const startedAt = e.first_activity_ms ?? null;
    const elapsedMs = rowElapsedMs({
      wakeSinceMs: wake ? wake.sinceMs : null,
      reportAtMs: report ? (report.atMs ?? now) : null,
      stale: dot === "stale",
      firstActivityMs: startedAt,
      lastActivityMs: lastActivity,
      now,
    });
    const tokens = u ? u.context_tokens : null;
    // s836 point Q: everything the row does not print, in the whole row's tooltip.
    const rowTitle = [
      title,
      // T1765: a row back in the live list after a report says on what evidence.
      ...(wake ? [wakeTitle(wake)] : []),
      modelId
        ? `Model: ${modelId} (from this subagent's own transcript, or the spawn alias until it answers).`
        : "The dispatch named no model, so this subagent inherits the parent session's.",
      // L12: the effort sentence from the one pure column, as on every other surface.
      effortColumn(u?.effort, paneEffort, paneEffortSource, definitionEffort, asked).title,
      startedAt ? `Started ${new Date(startedAt).toLocaleTimeString()}.` : "Start time unknown.",
      `Working dir: ${e.working_dir ?? "unknown"}.`,
      // s836 point Q: the branch is recorded nowhere the launcher reads (the sidecar carries only
      // `worktreePath`), and no git convention is assumed.
      "Worktree branch: not recorded by Claude Code (the sidecar carries the directory only).",
    ].join(" ");
    return (
      <li
        key={e.agent_id}
        data-testid="panel-agent-row"
        title={rowTitle}
        className="lc-subagent-row"
        // B183 (6): every row's sweep runs on one clock, so a row that stops (a new <li> in the
        // done fold) fades its light out where the working row had it (lib/sweep-phase.ts).
        ref={lockSweepPhase}
        // B103 (5): a row that is working gets the working pane's sweep (shell.css).
        data-working={dotIsRunning(dot) || undefined}
        data-sweep-end={(!dotIsRunning(dot) && sweepEnding(e.agent_id)) || undefined}
        tabIndex={canEnter ? 0 : undefined}
        onKeyDown={
          canEnter
            ? (ev) => {
                if (ev.key === "Enter" && ev.target === ev.currentTarget) {
                  onEnter({ parentSessionId: sessionId, agentId: e.agent_id, title, workingDir: e.working_dir ?? null });
                }
              }
            : undefined
        }
        // s836 point N: the whole row opens the subagent (the icons stopPropagation). s829 / T1784: a
        // row known only from its DISPATCH has no transcript yet, so it is no door; the tooltip says why.
        onClick={
          canEnter
            ? () => onEnter({ parentSessionId: sessionId, agentId: e.agent_id, title, workingDir: e.working_dir ?? null })
            : undefined
        }
        style={{
          display: "grid",
          // dot | kind | model | what it is doing | clock | tokens | icons; T1873: model "Opus 5.5 · med".
          gridTemplateColumns: `2ch ${kindCh}ch 16ch 1fr 8ch 7ch 5ch`,
          alignItems: "baseline",
          columnGap: 8,
          padding: "2px 0",
          minHeight: 24,
          position: "relative",
          cursor: canEnter ? "pointer" : "default",
        }}
      >
        <span
          aria-hidden
          data-testid="panel-agent-dot"
          data-dot={dot}
          title={dot === "stale" ? unknownTitle(lastActivity) : DOT_TITLE[dot]}
          className={dot === "working" ? "lc-dot-pulse" : undefined}
          style={{
            color:
              dot === "failed"
                ? "var(--subagent-failed)"
                : dot === "finished"
                  ? "var(--subagent-done)"
                  : "var(--fg-muted)",
          }}
        >
          {DOT_GLYPH[dot]}
        </span>
        {/* Q: the worker KIND - what sort of agent this is, the thing that is the same across
            every dispatch of it, so the eye can group the rows. */}
        <span
          data-testid="panel-agent-kind"
          style={{
            color: "var(--fg-primary)",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
        >
          {kind}
        </span>
        <span
          data-testid="panel-agent-model"
          style={{
            color: "var(--fg-muted)",
            overflow: "hidden",
            whiteSpace: "nowrap",
            textOverflow: "ellipsis",
          }}
        >
          {/* B100: just the model and the effort; where each came from is in the tooltip. */}
          {modelText}
          {/* s837 point 8: the effort is its own token after a separator. T1873: a short word. */}
          {effort && (
            <span
              data-testid="panel-agent-effort"
              data-source={effort.source}
              title={effortColumn(u?.effort, paneEffort, paneEffortSource, definitionEffort, asked).title}
            >
              {modelText ? " · " : ""}
              {effort.label}
            </span>
          )}
        </span>
        <span
          data-testid="panel-agent-activity"
          style={{
            color: "var(--fg-muted)",
            minWidth: 0,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
        >
          {/* T1784: a RUNNING row with no tool call yet says "working" (a `?` read as broken, ""
              as idle). Never a guess about WHAT it does. */}
          {activity ?? (dotIsRunning(dot) ? "working" : "")}
        </span>
        <span
          data-testid="panel-agent-elapsed"
          style={{
            color: "var(--fg-secondary)",
            textAlign: "right",
            fontVariantNumeric: "tabular-nums",
          }}
        >
          {elapsedMs !== null ? formatElapsedClock(elapsedMs) : ""}
        </span>
        <span
          data-testid="panel-agent-tokens"
          // B250 B22: the cell stays bare (s836: never "248.8k tok"); the unit is on hover.
          title={tokens ? `${formatTokensCompact(tokens)} tokens used by this agent so far` : undefined}
          style={{
            color: "var(--fg-muted)",
            textAlign: "right",
            fontVariantNumeric: "tabular-nums",
          }}
        >
          {/* B492: 0 is "no usage read yet": the cell stays empty until a figure comes */}
          {tokens ? formatTokensCompact(tokens) : ""}
        </span>
        {/* T1829: TEXT buttons, shown on row hover and focus, overlaying the row's right end, so the
            columns never move. */}
        <span data-testid="panel-agent-icons" className="lc-row-actions">
          <button
            type="button"
            className="lc-row-action"
            disabled={!canEnter}
            onClick={(ev) => {
              ev.stopPropagation();
              onEnter({ parentSessionId: sessionId, agentId: e.agent_id, title, workingDir: e.working_dir ?? null });
            }}
            title={
              !canEnter
                ? NO_DOOR_REASON
                : finished
                  ? "Open this subagent's report"
                  : "Show this subagent's conversation in this pane. The session pane stays mounted behind it; Esc comes back."
            }
          >
            Open
          </button>
          <button
            type="button"
            className="lc-row-action"
            disabled={!canEnter}
            onClick={(ev) => {
              ev.stopPropagation();
              const state: SubagentState = wake
                ? "running"
                : subagentStateFromReport(report?.status);
              void openSubagentWindow(sessionId, e.agent_id, title, state).catch(() => {});
            }}
            title={canEnter ? "Open this subagent in its own window" : NO_DOOR_REASON}
          >
            Pop out
          </button>
        </span>
        {/* B373: the sweep's track (shell.css .lc-subagent-sweep): it clips the light, which moves by
            transform, so the row itself clips nothing (the last action's focus ring stays whole).
            Last in the row, so it paints over the actions' bottom edge as the old ::after did. */}
        {(dotIsRunning(dot) || sweepEnding(e.agent_id)) && <span aria-hidden className="lc-subagent-sweep" />}
      </li>
    );
  };

  // B226: the done list's toggle lives in the header row (the "N done" chip).
  const doneList: DoneListToggle = {
    open: showFinished,
    onToggle: () => setShowFinished((v) => !v),
    detail: groups.map((g) => `${g.entries.length} ${DONE_GROUP_LABEL[g.group]}`).join(" · "),
  };

  // The three labelled groups, drawn only when the fold is open. The label is what turns "4 done"
  // into an answer to the maintainer's question ("what does 4 stopped mean?").
  const groupRows = groups.map((g) => (
    <Fragment key={g.group}>
      <li
        data-testid={`panel-agents-group-${g.group}`}
        style={{
          padding: "3px 0 1px",
          color: "var(--fg-muted)",
          fontSize: 11,
          letterSpacing: "0.04em",
          textTransform: "uppercase",
        }}
      >
        {DONE_GROUP_LABEL[g.group]} {"\u00b7"} {g.entries.length}
      </li>
      {g.entries.map(renderRow)}
    </Fragment>
  ));

  // s836 point K: nothing running -> the tray IS the fold line.
  if (rows.length === 0) {
    return (
      <>
      {header?.(runningCount, done.length, doneList)}
      <div data-testid="subagents-panel" data-collapsed="true" className="lc-subagents-body">
        {showFinished && (
          <ul style={{ listStyle: "none", margin: 0, padding: 0, maxHeight: 200, overflowY: "auto" }}>
            {groupRows}
          </ul>
        )}
      </div>
      </>
    );
  }

  // T1829: the header row (the fold) above, then the body.
  return (
    <>
    {header?.(runningCount, done.length, doneList)}
    <div data-testid="subagents-panel" className="lc-subagents-body">
      <ul style={{ listStyle: "none", margin: 0, padding: 0, maxHeight: 160, overflowY: "auto" }}>
        {rows.map(renderRow)}
        {/* s836 point K: the live rows keep the top; B226: the done ones open from the header's chip. */}
        {showFinished && groupRows}
      </ul>
    </div>
    </>
  );
}

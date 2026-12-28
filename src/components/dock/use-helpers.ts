// The helpers of a session (Claude Code's subagents) as the bottom panel shows them: who they are, what each does now, for
// how long, and how it ended. One list from the parent's transcript (its dispatches and the reports that came back) and the
// files Claude Code writes for each; its own screen is read for one fact, which agent types it sees running.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { latestCardsByAgent, rowTitle } from "@/lib/agent-cards";
import { parseAgentDefinition } from "@/lib/agent-definitions";
import { wakeTitle, wokenAgents } from "@/lib/agent-wake";
import type { RenderedMessage } from "@/lib/claude-session";
import { useSharedNow } from "@/lib/shared-clock";
import { onSessionChange } from "@/lib/session-change";
import { formatTokensCompact } from "@/lib/statusline-bridge";
import { sortDiskAgents } from "@/lib/subagent-disk-state";
import { effortColumn, type PaneEffortSource } from "@/lib/subagent-effort";
import { deriveActiveSubagents, finishedAgentReports, mergeAgentReports, type AgentReport } from "@/lib/subagent-list";
import { closedDispatchReports, mergePanelEntries, panelDot, panelWake, rowElapsedMs, stripLiveTypes } from "@/lib/subagent-panel";
import { activityColumn, DOT_TITLE, dotIsRunning, doneGroupFor, effortMark, formatElapsedClock, modelFamily, unknownTitle, type SubagentDot } from "@/lib/subagent-row";
import { listSubagents, subagentStateEvent, subagentStateFromReport, SUBAGENT_STATE_REQUEST_EVENT, type SubagentEntry, type SubagentState } from "@/lib/subagent-view";
import { ccAgentDefinitions, emitEvent, listenEvent, subagentUsage, type RestoredAgent, type SubagentUsage } from "@/lib/tauri";
import { usePtyAgentsStore } from "@/stores/ptyAgentsStore";
import { useWorkerReportStore } from "@/stores/workerReportStore";

export interface HelperSource {
  messages: RenderedMessage[];
  sessionId?: string;
  /** The project's folder: its agent definitions. */
  workingDir?: string;
  /** What a helper inherits when its dispatch named nothing. */
  paneEffort?: string;
  paneModel?: string;
  paneEffortSource?: PaneEffortSource;
  /** From the whole history of a resumed session, which the drawn messages are only the end of. */
  restoredAgents?: RestoredAgent[];
  restoredReports?: Map<string, AgentReport>;
  restoredClosedDispatches?: Set<string>;
}

/** One helper of the panel. */
export interface Helper {
  id: string;
  name: string;
  dot: SubagentDot;
  running: boolean;
  /** What it does now, or how it ended. */
  doing: string;
  time: string;
  /** All the row does not print: its kind, model, effort, tokens, folder. */
  hint: string;
  /** Its conversation can be opened (Claude Code writes the file a second after the dispatch). */
  canOpen: boolean;
  workingDir: string | null;
  state: SubagentState;
}

/** The session's `subagents/` folder, one entry per dispatched agent: read when the panel mounts and when the session's
 *  files change, never on a clock. */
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

/** Agent type -> the effort its definition file declares (the project's before the user's): what a helper runs with before
 *  its first call. Read once per folder, only while there are rows. */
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

/** What each helper's own transcript says it uses and does; read again only when that helper wrote since the last read. */
function useHelperUsage(sessionId: string | undefined, entries: SubagentEntry[]): Record<string, SubagentUsage | null> {
  const [usage, setUsage] = useState<Record<string, SubagentUsage | null>>({});
  const readAt = useRef<Record<string, number | null>>({});
  const sig = useRef<Record<string, string>>({});
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => void (mounted.current = false);
  }, []);
  useEffect(() => {
    readAt.current = {};
    sig.current = {};
  }, [sessionId]);
  const activity = entries.map((e) => `${e.tool_use_id ?? ""}:${e.last_activity_ms ?? ""}`).join(",");
  useEffect(() => {
    if (!sessionId) return;
    for (const e of entries) {
      const id = e.tool_use_id;
      const at = e.last_activity_ms ?? null;
      if (!id || (id in readAt.current && readAt.current[id] === at)) continue;
      readAt.current[id] = at;
      subagentUsage(sessionId, id).then((u) => {
        const now = JSON.stringify(u);
        if (!mounted.current || now === sig.current[id]) return;
        sig.current[id] = now;
        setUsage((prev) => ({ ...prev, [id]: u }));
      }, () => {}); // no transcript yet: nothing is claimed
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `activity` says when an entry changed
  }, [sessionId, activity]);
  return usage;
}

export function useHelpers({ messages, sessionId, workingDir, paneEffort, paneModel, paneEffortSource, restoredAgents, restoredReports, restoredClosedDispatches }: HelperSource, reading: boolean) {
  const live = useMemo(() => deriveActiveSubagents(messages).filter((s) => !restoredClosedDispatches?.has(s.id)), [messages, restoredClosedDispatches]);
  // who filed a report and how it went: the only source that knows a helper is done; the drawn messages are the newer record
  const notified = useMemo(() => mergeAgentReports(restoredReports, finishedAgentReports(messages)), [messages, restoredReports]);
  // the newest one that finished or failed is news (a sound, a toast); one the user stopped is not
  useEffect(() => {
    if (!sessionId) return;
    let latest = 0;
    notified.forEach((r) => {
      if (r.outcome !== "stopped" && r.atMs > latest) latest = r.atMs;
    });
    if (latest > 0) useWorkerReportStore.getState().publish(sessionId, latest);
  }, [sessionId, notified]);

  const entries = useSubagentEntries(sessionId, true);
  // a dispatch that waited for its answer ends with its result: it files no report
  const reports = useMemo(() => mergeAgentReports(closedDispatchReports(messages, entries), notified), [messages, entries, notified]);
  const woken = useMemo(() => wokenAgents(messages), [messages]);
  const restoredReportIds = useMemo(() => new Set(restoredReports?.keys() ?? []), [restoredReports]);
  const screen = usePtyAgentsStore((s) => (sessionId ? s.bySession[sessionId] : undefined));
  const liveTypes = useMemo(() => stripLiveTypes(screen), [screen]);
  const all = useMemo(() => sortDiskAgents(mergePanelEntries(entries, live)), [entries, live]);
  const usage = useHelperUsage(reading ? sessionId : undefined, all);
  const definitions = useDefinitionEfforts(workingDir, all.length > 0);
  const asked = useMemo(() => new Map(live.filter((s) => s.effort).map((s) => [s.id, s.effort!])), [live]);

  // the name is the last thing it was asked to do: a helper woken again is on its next task
  const cards = useMemo(() => latestCardsByAgent(messages), [messages]);
  const before = useMemo(() => new Map((restoredAgents ?? []).map((e) => [e.agent_id, e])), [restoredAgents]);
  const idOf = useMemo(() => new Map((restoredAgents ?? []).filter((e) => e.tool_use_id).map((e) => [e.tool_use_id!, e.agent_id])), [restoredAgents]);

  const now = useSharedNow(all.length > 0);

  const stateOf = useCallback((id: string): SubagentState => (woken.has(id) ? "running" : subagentStateFromReport(reports.get(id)?.status)), [reports, woken]);
  useAnnouncedStates(sessionId, stateOf, reports, woken);

  const ctx = { reports, woken, restoredReportIds, liveTypes, now, lastActivityByToolUse: Object.fromEntries(Object.entries(usage).map(([id, u]) => [id, u?.last_activity_ms ?? null])) };
  const helpers = all.map((e): Helper => {
    const report = reports.get(e.agent_id);
    const wake = panelWake(e, ctx);
    const dot = panelDot(e, ctx);
    const running = dotIsRunning(dot);
    const u = e.tool_use_id ? usage[e.tool_use_id] : null;
    const kind = e.agent_type ?? "agent";
    const at = u?.last_activity_ms ?? e.last_activity_ms ?? null;
    const finished = !wake && (report?.outcome === "finished" || (!report && dot === "finished"));
    const asId = idOf.get(e.tool_use_id ?? "") ?? e.tool_use_id ?? e.agent_id;
    const name = wake?.title ?? rowTitle(e.description ?? e.agent_id, cards.get(e.agent_id) ?? cards.get(asId), (before.get(e.agent_id) ?? before.get(asId))?.latest_card).title;
    const model = u?.model ?? e.model;
    const definition = definitions.get(kind) ?? null;
    const wanted = e.tool_use_id ? (asked.get(e.tool_use_id) ?? null) : null;
    const effort = effortMark(u?.effort, paneEffort, definition, wanted);
    const start = e.first_activity_ms ?? null;
    const ms = rowElapsedMs({ wakeSinceMs: wake ? wake.sinceMs : null, reportAtMs: report ? (report.atMs ?? now) : null, stale: dot === "stale", firstActivityMs: start, lastActivityMs: at, now });
    const activity = activityColumn({ finished, lastAction: u?.last_action, lastLine: e.last_line, toolCalls: u?.tool_calls, wokenBy: wake?.source ?? null });
    return {
      id: e.agent_id, name, dot, running, canOpen: e.has_transcript, workingDir: e.working_dir ?? null, state: wake ? "running" : stateOf(e.agent_id),
      doing: activity ?? (running ? "working" : ""),
      time: ms === null ? "" : formatElapsedClock(ms),
      hint: [
        name,
        [kind, modelFamily(model) ?? modelFamily(paneModel), effort?.label, u?.context_tokens ? `${formatTokensCompact(u.context_tokens)} tokens` : null].filter(Boolean).join(" · "),
        dot === "stale" ? unknownTitle(at) : dot === "idle" && at === null && start === null ? "Just started: it has written nothing yet." : DOT_TITLE[dot],
        wake && wakeTitle(wake),
        model ? `Model: ${model} (from its own transcript, or the dispatch until it answers).` : "The dispatch named no model, so it runs on the session's.",
        effortColumn(u?.effort, paneEffort, paneEffortSource, definition, wanted).title,
        start && `Started ${new Date(start).toLocaleTimeString()}.`,
        e.working_dir && `Folder: ${e.working_dir}`,
        !e.has_transcript && "Claude Code has written nothing of it yet, so there is nothing to open.",
      ].filter(Boolean).join("\n"),
    };
  });
  return { working: helpers.filter((h) => doneGroupFor(h.dot) === null), done: helpers.filter((h) => doneGroupFor(h.dot) !== null), running: helpers.filter((h) => h.running).length, stateOf };
}

/** A helper's own window lives in another web view and cannot read these messages: each change of state is announced to it,
 *  and it may ask when it opens. */
function useAnnouncedStates(sessionId: string | undefined, stateOf: (id: string) => SubagentState, reports: Map<string, unknown>, woken: Map<string, unknown>) {
  const announced = useRef(new Map<string, SubagentState>());
  const latest = useRef(stateOf);
  latest.current = stateOf;
  useEffect(() => {
    for (const id of new Set([...reports.keys(), ...woken.keys()])) {
      const state = stateOf(id);
      if (announced.current.get(id) === state) continue;
      announced.current.set(id, state);
      emitEvent(subagentStateEvent(id), { state }).catch(() => {}); // outside Tauri there is nobody to tell
    }
  }, [reports, woken, stateOf]);
  useEffect(() => {
    if (!sessionId) return;
    return listenEvent<{ parentSessionId?: string; agentId?: string }>(SUBAGENT_STATE_REQUEST_EVENT, (p) => {
      if (p?.parentSessionId !== sessionId || !p.agentId) return;
      emitEvent(subagentStateEvent(p.agentId), { state: latest.current(p.agentId) }).catch(() => {});
    }, () => {});
  }, [sessionId]);
}

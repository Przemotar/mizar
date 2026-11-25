// T1784 (owner ruling s847 09:29) — ONE subagent panel, and this is the list it draws.
//
// Before: three shapes fought for the frame (Claude Code's own agents strip parsed off the
// screen, the transcript-derived live tray, the from-disk preview), and the winner changed
// mid-run because CC prints its strip for only a few seconds after a dispatch. His ruling: one
// panel fed from what the LAUNCHER knows — the parent transcript's dispatches and the subagent
// files on disk — with CC's screen strip demoted to a liveness signal.
//
// Pure on purpose: the merge is where a row can go missing or be duplicated, and that is one line
// of test here instead of a render.

import { isAsyncLaunchAck, type ActiveSubagent } from "@/lib/subagent-list";
import type { RenderedMessage } from "@/lib/claude-session";
import type { SubagentEntry } from "@/lib/subagent-view";
import type { PtyAgentsStrip } from "@/lib/pty-agents";
import { WRITING_WINDOW_MS, doneGroupFor, dotIsRunning, subagentDot, type SubagentDot } from "@/lib/subagent-row";
import type { AgentReport } from "@/lib/subagent-list";
import { wakeStateFor, type Wake } from "@/lib/agent-wake";

/**
 * A dispatch the `subagents/` dir does not know yet, as a panel row.
 *
 * Claude Code writes the sidecar within about a second of the dispatch, so this shape is what the
 * panel shows in that gap — and after a `--resume`, for a dispatch whose file the previous process
 * wrote elsewhere. Everything it cannot know is `null`, never a zero: no transcript, no last line,
 * no last activity. `agent_id` is prefixed so it can never collide with a real `agent-<hash>`.
 */
export function dispatchAsEntry(s: ActiveSubagent): SubagentEntry {
  return {
    agent_id: `dispatch:${s.id}`,
    tool_use_id: s.id,
    agent_type: s.subagentType,
    description: s.title,
    model: s.model,
    spawn_depth: s.depth,
    last_activity_ms: null,
    first_activity_ms: s.startedAt,
    has_transcript: false,
    last_line: null,
    stopped_by_user: false,
    finished: false,
    working_dir: null,
  };
}

/**
 * The panel's rows: every subagent file this session wrote, plus every live dispatch that has no
 * file yet. Matched on the dispatch's `tool_use` id — the one identifier both sources carry.
 */
export function mergePanelEntries(
  entries: SubagentEntry[],
  live: ActiveSubagent[],
): SubagentEntry[] {
  const known = new Set(entries.map((e) => e.tool_use_id).filter((id): id is string => Boolean(id)));
  return [...entries, ...live.filter((s) => !known.has(s.id)).map(dispatchAsEntry)];
}

/**
 * B585 (4), QA5 C05: a SYNCHRONOUS dispatch ends with its `tool_result` and files no
 * `<task-notification>`, so the report map had nothing for it; its subagent file had been written
 * seconds before, and the row read "running" (then "idle", still counted) for ten minutes after
 * Claude Code said "done". The parent's result is Claude Code's own record that the agent ended:
 * a report keyed like the notifications (the agent id of the file whose `tool_use_id` is the
 * dispatch, else the dispatch row's own id). A background dispatch's result is only the launch
 * ack; its notification still decides.
 */
export function closedDispatchReports(
  messages: RenderedMessage[],
  entries: SubagentEntry[],
): Map<string, AgentReport> {
  const agentIdByToolUse = new Map<string, string>();
  const lastWriteByToolUse = new Map<string, number>();
  for (const e of entries) {
    if (!e.tool_use_id) continue;
    agentIdByToolUse.set(e.tool_use_id, e.agent_id);
    if (e.last_activity_ms) lastWriteByToolUse.set(e.tool_use_id, e.last_activity_ms);
  }
  const out = new Map<string, AgentReport>();
  for (const m of messages) {
    for (const b of m.contentBlocks) {
      if (b.type !== "tool_use" || (b.toolName !== "Agent" && b.toolName !== "Task") || !b.result) continue;
      // B585 review (5): a background launch is known by its result's fields too (`isAsync`, status
      // `async_launched`, as `isBackgroundAgent` reads them), not only by the ack's text
      const meta = b.result.meta;
      if (meta?.isAsync === true || meta?.status === "async_launched" || isAsyncLaunchAck(b.result.content)) continue;
      const failed = b.result.isError;
      out.set(agentIdByToolUse.get(b.toolUseId) ?? `dispatch:${b.toolUseId}`, {
        status: failed ? "failed" : "completed",
        outcome: failed ? "failed" : "finished",
        // B585 review (1): when it ENDED - the result's own time, else the agent's last write; the
        // dispatch's time made the row's clock negative (0:00)
        atMs: b.result.atMs ?? lastWriteByToolUse.get(b.toolUseId) ?? m.timestamp,
      });
    }
  }
  return out;
}

/**
 * The row's clock (s836 point 10 / E, T1765): from its first write (or the message that woke it) to
 * now while it runs, to its report when it reported, to its last write when it went stale.
 */
export function rowElapsedMs(args: {
  wakeSinceMs: number | null;
  reportAtMs: number | null;
  stale: boolean;
  firstActivityMs: number | null;
  lastActivityMs: number | null;
  now: number;
}): number | null {
  const { wakeSinceMs, reportAtMs, stale, firstActivityMs, lastActivityMs, now } = args;
  const endsAt = wakeSinceMs !== null ? now : reportAtMs !== null ? reportAtMs : stale ? (lastActivityMs ?? now) : now;
  const from = wakeSinceMs !== null ? wakeSinceMs : firstActivityMs;
  return from ? endsAt - from : null;
}

/**
 * The liveness signal, and the ONLY thing CC's screen strip is still used for (T1784).
 *
 * CC prints a row per running agent with its TYPE and no id, so the finest grain honestly
 * available is "an agent of this type is on Claude Code's screen right now". A row is never drawn
 * or dropped because of this set — it only upgrades a dot that has no transcript evidence yet.
 */
export function stripLiveTypes(strip: PtyAgentsStrip | null | undefined): Set<string> {
  const out = new Set<string>();
  for (const r of strip?.rows ?? []) {
    const t = r.type?.trim();
    if (t) out.add(t);
  }
  return out;
}

/** T1858: everything a row's dot depends on, for one panel at one instant. */
export interface PanelDotContext {
  reports: Map<string, AgentReport>;
  woken?: Map<string, Wake>;
  restoredReportIds?: Set<string>;
  liveTypes?: Set<string>;
  /** tool_use id -> the freshest last-activity the usage poll saw (the expanded panel's poll). */
  lastActivityByToolUse?: Record<string, number | null | undefined>;
  now: number;
}

function lastActivityOf(e: SubagentEntry, ctx: PanelDotContext): number | null {
  const polled = e.tool_use_id ? ctx.lastActivityByToolUse?.[e.tool_use_id] : undefined;
  return polled ?? e.last_activity_ms ?? null;
}

/** T1765: the wake of a reported row, or null - a worker woken after its report is live again. */
export function panelWake(e: SubagentEntry, ctx: PanelDotContext) {
  const report = ctx.reports.get(e.agent_id);
  if (!report) return null;
  return wakeStateFor({
    reportedAtMs: report.atMs,
    wake: ctx.woken?.get(e.agent_id),
    lastActivityMs: lastActivityOf(e, ctx),
    // the transcript-growth signal is for the RESUME case only (a report the window cannot see)
    restoredReport: ctx.restoredReportIds?.has(e.agent_id) ?? false,
  });
}

/**
 * T1858 (owner s850 21:41) - THE dot of a panel row, for the folded line and the open panel alike.
 * The two used to be computed apart: folded, from a clock that stopped ticking once no dispatch was
 * open in the rendered window, so a quiet agent never aged into "unknown" and the fold read
 * "4 running · 3 done" while the open panel read "0 running · 7 done".
 */
export function panelDot(e: SubagentEntry, ctx: PanelDotContext): SubagentDot {
  const report = ctx.reports.get(e.agent_id);
  const lastActivityMs = lastActivityOf(e, ctx);
  // a woken worker is judged by the ordinary liveness rules, its (older) report ignored
  if (panelWake(e, ctx)) return subagentDot({ lastActivityMs, now: ctx.now });
  // B495: Claude Code's sidecar says the agent ended - a plugin-steered agent may leave no transcript
  // and no report, and its row used to say "working" forever. A write inside the writing window
  // still wins (a finished agent woken again).
  if (e.finished && !report && !(lastActivityMs && ctx.now - lastActivityMs <= WRITING_WINDOW_MS)) return "finished";
  // T1784: CC's own screen lists an agent of this type - running, until a report or a write says
  // otherwise (the strip lingers for seconds after an agent ends)
  if (!report && !lastActivityMs && e.agent_type && ctx.liveTypes?.has(e.agent_type)) return "working";
  return subagentDot({
    finished: report?.outcome === "finished",
    failed: report?.outcome === "failed",
    stopped: report?.outcome === "stopped",
    lastActivityMs,
    now: ctx.now,
  });
}

/** T1858: the header's two counts, from the same dots the rows draw. A silent agent past the stale
 *  window is "unknown" - in the done fold, never counted as running. */
export function panelCounts(entries: SubagentEntry[], ctx: PanelDotContext): { running: number; done: number } {
  let running = 0;
  let done = 0;
  for (const e of entries) {
    const dot = panelDot(e, ctx);
    if (doneGroupFor(dot) !== null) done += 1;
    else if (dotIsRunning(dot)) running += 1;
  }
  return { running, done };
}

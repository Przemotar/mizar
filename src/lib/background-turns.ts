// T1830 (owner s849) — a turn started by a background notification collapses to one row.
//
// His words: while he talks something through with the session and a worker comes back (or the
// session continues its own work), the answer to HIS question gets buried — the next reply, the
// one to the notification, lands right below it and the two overlap.
//
// MEASURED (the s849 orchestrator transcript, Claude Code 2.1.280): 57 `user` records carry
// `origin.kind === "task-notification"` and a string body `<task-notification>…</task-notification>`
// (worker finished, background command finished, heartbeat re-armed); the operator's own messages
// carry `origin.kind === "human"`. Everything the model does after a notification, up to the next
// message the operator acted on, is a BACKGROUND turn.
//
// B23 (owner 2026-09-29, "critical"): the collapse hid the turn's own REPLY too - after a resume
// three "Background update" rows in a row stood where the session had delivered the finished work
// and its link, and it read as lost messages. Owner's pick: only the work folds (tools, thinking,
// intermediate prose); the turn's closing reply - the assistant prose at its END - always shows
// under the row, and the row says what it hides.
//
// Both markers must agree before anything is collapsed: the origin label AND a body that parses as
// a notification. Any other shape (an unmarked turn, a system-reminder-only row, a message that
// merely quotes the format) renders normally — a collapse rule that guesses hides the one row the
// reader needed.

import type { RenderUnit } from "./action-grouping";
import { monitorNoticeOf, monitorPayloadsLine, parseTaskNotification } from "./task-notification";
import { userText } from "./task-notification-groups";
import { LABELS } from "./user-turn-origin";

export interface BackgroundTurn {
  /** Unit index of the notification that started the turn. */
  start: number;
  /** Last unit index of the turn (inclusive). */
  end: number;
  /** B23: first unit of the closing reply (assistant prose at the end of the turn); `end + 1`
   *  when the turn ends in work. Units from here to `end` render even while the row is closed. */
  replyStart: number;
  /** B23: tool calls the closed row hides. */
  hiddenTools: number;
  /** The notification's `<summary>`, first line. */
  summary: string;
  /** B493 (16): the whole summary when the first line does not hold it (a multi-line or long
   *  command); the row shows it once opened. */
  fullSummary?: string;
  timestamp: number;
  /** B492: the Monitor events this row stands for, each one's own text (several when a run of
   *  events came back to back with no work between them). */
  monitorEvents?: string[];
}

/** B492: Claude Code's own line for a run of Monitor events: `Monitor event: tick 6-8 · <description>`. */
function monitorSummary(description: string, payloads: string[]): string {
  const line = monitorPayloadsLine(payloads);
  return `Monitor event: ${[line, description].filter(Boolean).join(" · ")}`;
}

/** B493 (16): a first line this long is cut by the row; the rest opens with it. */
const ROW_SUMMARY_CHARS = 120;

function fullSummaryOf(summary: string | null): string | null {
  const s = (summary ?? "").trim();
  if (!s) return null;
  return s.includes("\n") || s.length > ROW_SUMMARY_CHARS ? s : null;
}

export type BackgroundRow = {
  kind: "background";
  key: string;
  turn: BackgroundTurn;
  expanded: boolean;
};

/** One row per render unit. B168 (owner 2026-10-13) removed the "Fold older turns" variant, so
 *  this is a plain unit row; B264 O19 moved it here from turn-fold.ts, which held nothing else. */
export type DisplayRow = { kind: "unit"; key: string; unitIdx: number };

export function buildDisplayRows(units: RenderUnit[], unitKeys: string[]): DisplayRow[] {
  return units.map((_, i) => ({ kind: "unit", key: unitKeys[i] ?? `u-${i}`, unitIdx: i }));
}

export type ListRow = DisplayRow | BackgroundRow;

function userMsg(u: RenderUnit | undefined) {
  return u && u.kind === "message" && u.msg.role === "user" ? u.msg : null;
}

/** The notification a unit carries, when BOTH markers say it is one. */
function notificationOf(u: RenderUnit | undefined) {
  const msg = userMsg(u);
  if (!msg || msg.originLabel !== LABELS.notification) return null;
  const text = userText(msg);
  return text ? parseTaskNotification(text) : null;
}

/** A user row that ends the turn before it: anything but injected context (a skill body or a
 *  reminder is part of the turn it lands in, not a new one). */
function startsTurn(u: RenderUnit | undefined): boolean {
  const msg = userMsg(u);
  return !!msg && msg.originLabel !== LABELS.injected;
}

/** B23: assistant prose - a text block, or an assistant message made only of text. */
function isReply(u: RenderUnit | undefined): boolean {
  if (!u) return false;
  if (u.kind === "block") return u.block.type === "text" && u.block.text.trim() !== "";
  if (u.kind === "message") {
    const blocks = u.msg.contentBlocks;
    return u.msg.role === "assistant" && blocks.length > 0 && blocks.every((b) => b.type === "text") && blocks.some((b) => b.type === "text" && b.text.trim() !== "");
  }
  return false;
}

/** B283: a launcher row (the turn footer the `result` record appends, a notice) - not the model's
 *  work and not its reply, so it does not decide where the closing reply begins. */
function isSystemRow(u: RenderUnit | undefined): boolean {
  return !!u && u.kind === "message" && u.msg.role === "system";
}

function toolCount(u: RenderUnit | undefined): number {
  if (!u) return 0;
  if (u.kind === "group") return u.items.filter((it) => it.kind === "tool").length;
  if (u.kind === "block") return u.block.type === "tool_use" ? 1 : 0;
  if (u.kind === "message") return u.msg.contentBlocks.filter((b) => b.type === "tool_use").length;
  return 0;
}

export function findBackgroundTurns(units: RenderUnit[]): BackgroundTurn[] {
  const turns: BackgroundTurn[] = [];
  // B492: the previous turn when it was Monitor events alone (nothing ran after them).
  let lastMonitor: { taskId: string | null; description: string; turn: BackgroundTurn } | null = null;
  for (let i = 0; i < units.length; i++) {
    const n = notificationOf(units[i]);
    if (!n) continue;
    const monitor = monitorNoticeOf(n);
    let end = i;
    while (end + 1 < units.length && !startsTurn(units[end + 1])) end++;
    const msg = userMsg(units[i])!;
    // B283: the turn's footer (and any launcher notice) lands after its closing reply, inside the
    // turn; the reply is the prose before those rows, and they show with it.
    let tail = end;
    while (tail > i && isSystemRow(units[tail])) tail--;
    let replyStart = tail + 1;
    while (replyStart - 1 > i && isReply(units[replyStart - 1])) replyStart--;
    if (replyStart > tail) replyStart = end + 1;
    let hiddenTools = 0;
    for (let k = i + 1; k < replyStart; k++) hiddenTools += toolCount(units[k]);
    const summary = (n.summary ?? "").split("\n")[0]!.trim();
    if (monitor?.isEvent) {
      const payload = monitor.payload ?? "";
      const prev = lastMonitor;
      if (prev && prev.taskId === n.taskId && prev.turn.end === i - 1) {
        // Back to back with the previous run of this monitor's events: one row for the run.
        const events = [...(prev.turn.monitorEvents ?? []), payload];
        Object.assign(prev.turn, {
          end,
          replyStart: replyStart > end ? end + 1 : replyStart,
          hiddenTools: prev.turn.hiddenTools + hiddenTools,
          monitorEvents: events,
          summary: monitorSummary(prev.description, events.filter(Boolean)),
        });
      } else {
        const turn: BackgroundTurn = {
          start: i,
          end,
          replyStart,
          hiddenTools,
          summary: monitorSummary(monitor.description, payload ? [payload] : []),
          timestamp: msg.timestamp,
          monitorEvents: [payload],
        };
        turns.push(turn);
        lastMonitor = { taskId: n.taskId, description: monitor.description, turn };
      }
      // Work after the event ends the run: the next event opens a row of its own.
      if (end !== i) lastMonitor = null;
      i = end;
      continue;
    }
    lastMonitor = null;
    turns.push({
      start: i,
      end,
      replyStart,
      hiddenTools,
      summary,
      ...(fullSummaryOf(n.summary) ? { fullSummary: fullSummaryOf(n.summary)! } : {}),
      timestamp: msg.timestamp,
    });
    i = end;
  }
  return turns;
}

function firstUnitIdx(row: DisplayRow): number {
  return row.unitIdx;
}

/**
 * Replace every background turn in `rows` with ONE collapsed row (its units follow it when the row
 * is expanded; its closing reply follows it always - B23).
 * Rows outside background turns pass through unchanged, in order.
 */
/** The row key of a background turn. */
const turnKey = (turn: BackgroundTurn, unitKeys: string[]) => `bg-${unitKeys[turn.start] ?? turn.start}`;

/**
 * B765 (two reports 2.12): the background turn the session is IN while its turn runs
 * (the last turn, a notification started it, no message of his after it) - its row stays open so
 * the work shows as it comes, as a running action group does (B415); null when nothing runs or the
 * running turn is an ordinary one.
 */
export function runningBackgroundKey(units: RenderUnit[], unitKeys: string[], live: boolean): string | null {
  if (!live) return null;
  const last = findBackgroundTurns(units).at(-1);
  return last && last.end === units.length - 1 ? turnKey(last, unitKeys) : null;
}

export function collapseBackgroundTurns(
  rows: DisplayRow[],
  units: RenderUnit[],
  unitKeys: string[],
  expanded: ReadonlySet<string>,
  /** B765: the running turn's key (open unless he closed it while it runs). */
  live: { running?: string | null; closed?: ReadonlySet<string> } = {},
): ListRow[] {
  const turns = findBackgroundTurns(units);
  if (turns.length === 0) return rows;
  const turnOf = new Map<number, BackgroundTurn>();
  for (const t of turns) for (let i = t.start; i <= t.end; i++) turnOf.set(i, t);

  const out: ListRow[] = [];
  const emitted = new Set<BackgroundTurn>();
  for (const row of rows) {
    const turn = turnOf.get(firstUnitIdx(row));
    if (!turn) {
      out.push(row);
      continue;
    }
    const key = turnKey(turn, unitKeys);
    const open = expanded.has(key) || (key === live.running && !live.closed?.has(key));
    if (!emitted.has(turn)) {
      emitted.add(turn);
      out.push({ kind: "background", key, turn, expanded: open });
    }
    // B23: the closing reply shows under a closed row too.
    if (open || firstUnitIdx(row) >= turn.replyStart) out.push(row);
  }
  return out;
}

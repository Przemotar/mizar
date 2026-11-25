// T1746 item 3 (s832) — the post-turn footer's duration, or nothing.
//
// The footer read "✻ Baked for 0s" under every assistant message on the user's first real day of
// use. The cause was not a formatting bug: `Date.now() - (startedAt ?? now)` collapses to 0
// whenever the turn's start is unknown - a resumed session, or a turn that began before the view
// mounted - and the UI printed that zero as if it were a measurement.
//
// build.md rule 12: unknown is not zero. A duration we do not have is not reported at all.

import { isQueuedPromptRow } from "./pty-reply";
import { findComposerBlock } from "./pty-activity";

/**
 * Format a turn's duration for the footer.
 *
 * `null` = do not report one. That happens when the start is unknown, and also when the measured
 * span is negative (a clock adjustment) - neither is a duration worth printing.
 *
 * A genuine sub-second turn formats as "0s": that IS a measurement, and suppressing it would be
 * the mirror of the bug.
 */
export function formatTurnDuration(startedAt: number | null | undefined, now: number): string | null {
  return formatSpan(startedAt, now);
}

/**
 * s839 obs 15 — the CLOCK TIME the turn ended, the way Claude Code prints it.
 *
 * The terminal's footer reads `✻ Brewed for 24s · done 5:46 PM`; the pane's read `✻ Zested for 24s`
 * and dropped the half that answers "when was that?" — the question the operator asks when he comes
 * back to a pane that has been sitting finished for an hour. Formatted in the viewer's own locale
 * conventions with CC's shape (h:mm plus the day period), from the moment the turn ended.
 */
export function formatTurnDoneTime(now: number): string | null {
  return formatStamp(now, now);
}

/**
 * B493 (19): ONE stamp format for the conversation - a prompt's, a background update's, a turn's
 * done time: the clock time, with the day in front when it is not today, the way Claude Code prints
 * a done line of an older turn (`done Wed, 28 Oct, 2:04`). Null for an unknown time.
 */
// B640 (measured: 56 ms of a 6-pane restore): `toLocale*String` with options builds a new formatter
// on every call; the same two formatters, made once, print the same text.
let timeFmt: Intl.DateTimeFormat | null = null;
let dayFmt: Intl.DateTimeFormat | null = null;

export function formatStamp(ts: number, now: number = Date.now()): string | null {
  if (!Number.isFinite(ts)) return null;
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return null;
  timeFmt ??= new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
  const time = timeFmt.format(d);
  const today = new Date(now);
  const sameDay =
    d.getFullYear() === today.getFullYear() && d.getMonth() === today.getMonth() && d.getDate() === today.getDate();
  if (sameDay) return time;
  dayFmt ??= new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short" });
  return `${dayFmt.format(d)}, ${time}`;
}

/** The past-tense words a done line uses when Claude Code's own one is not on screen. */
export const DONE_VERBS = ["Baked", "Brewed", "Cooked", "Crafted", "Forged", "Stewed", "Whisked", "Zested"] as const;

/**
 * B493 (15): the done line of a turn in a REPLAYED history, from its `system/turn_duration` record
 * (the duration and the record's time) - the same words the live footer uses (`turnFooterText`).
 * The verb is not in any record; a stable pick from the duration keeps a re-render from changing it.
 */
export function historyTurnFooterText(durationMs: number, endedAt: number, now: number = Date.now()): string {
  const done = formatStamp(endedAt, now);
  const verb = DONE_VERBS[Math.abs(Math.floor(durationMs / 1000)) % DONE_VERBS.length]!;
  return turnFooterText({ verb, ccMs: durationMs, startedAt: null, now: endedAt, usageText: "", doneText: done ? ` · done ${done}` : "" });
}

/**
 * B250 A15 / B17: the footer's words. `ccMs` = Claude Code's own duration (its `turn_duration`
 * record), preferred to the launcher's wall clock (which also counted a permission card's wait).
 * A turn with no known duration, or under a second, prints no "for ..." and no verb: "✻ done 12:56"
 * (CC prints a verb only with a duration; "Zested · done" read as a lost number).
 */
export function turnFooterText(o: {
  verb: string;
  ccMs?: number | null;
  startedAt: number | null | undefined;
  now: number;
  usageText: string;
  doneText: string;
}): string {
  const span =
    typeof o.ccMs === "number" && Number.isFinite(o.ccMs) && o.ccMs >= 0
      ? formatSpan(0, o.ccMs)
      : formatSpan(o.startedAt, o.now);
  if (span && span !== "0s") return `✻ ${o.verb} for ${span}${o.usageText}${o.doneText}`;
  const rest = `${o.usageText}${o.doneText}`.replace(/^ · /, "");
  return rest ? `✻ ${rest}` : "✻ done";
}

/**
 * B319: Claude Code's done line, `✻ Baked for 3s · done 3:34 PM`. Localisation-proof: one of CC's
 * spinner glyphs IN COLUMN 0 (every done line in `tui-fixtures` is `✻`; the set is CC's spinner
 * frames), ONE word (any letters: "Sautéed"), " for ", a time; nothing after the time is read.
 * Column 0 keeps out a reply's indented text (`  ✓ Waited for 3s`); the glyph set keeps out the
 * prompt glyph `❯` (`❯ wait for 5s`), the thinking row (`∴ Thought for 3s`) and the activity summary
 * (`● Thinking for 3s, …`); the live spinner has no " for ".
 */
const CC_DONE_LINE_RE = /^[·✢✳✶✻✽*] (\p{L}[\p{L}'’-]*) for ((?:\d+h\s*)?(?:\d+m\s*)?(?:\d+s)?)(?=\s|·|$)/u;

/** B319: the operator's prompt as Claude Code echoes it above the turn (`❯ text`, column 0). */
const PROMPT_ECHO_RE = /^[❯>](?:\s|$)/u;

/**
 * B319: the verb Claude Code drew on the turn's done line, or null. No transcript record carries it
 * (`system/turn_duration` has `durationMs` only), so the screen is its one source. The scan is
 * bounded to the CURRENT turn: it starts above the input box (a draft there is not a done line) and
 * stops at the prompt echo above, so an earlier turn's line is never read. With no ruled box on
 * screen an empty lowest prompt row is taken for the box and skipped. Only the lowest done line
 * counts, and only when the time it shows is the turn's `spanMs` (whole seconds, floored or rounded).
 */
export function ccDoneVerb(lines: readonly string[], spanMs: number): string | null {
  return ccDoneLine(lines, spanMs)?.verb ?? null;
}

/** B491 (finding 6): the jobs Claude Code names at the end of its done line, `✻ Baked for 59s · done
 *  19:45 · 1 shell, 1 monitor still running` (MEASURED 2.1.319); the launcher's line dropped them. */
const CC_DONE_TAIL_RE = /\s·\s([^·]*\bstill running)\s*$/u;

/**
 * B491: the synthesized `result` of a SUB-turn: Claude Code wrote its `turn_duration` with background
 * agents still pending (`pendingBackgroundAgentCount`, forwarded as `pending_background_agents`).
 * Returns the pending count (0 = a real turn end). The turn goes on - its screen says `Waiting for N background agents to finish` and the spinner runs.
 */
export function subTurnEnd(evt: unknown): number {
  const n = (evt as { pending_background_agents?: unknown } | null)?.pending_background_agents;
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** B319 / B491: the verb of Claude Code's done line for this turn and its jobs tail (` · 1 shell still
 *  running`, "" when none), or null - see `ccDoneVerb` for which line counts. */
export function ccDoneLine(lines: readonly string[], spanMs: number): { verb: string; tail: string } | null {
  if (!Number.isFinite(spanMs) || spanMs < 0) return null;
  const composer = findComposerBlock(lines as string[]);
  // The prompt line sits under the box's opening rule: start above that rule. A capture with no
  // rules around the box (2.1.274's `stream-reply-code`): the lowest prompt row, when EMPTY, is the
  // box and is skipped; any other prompt row ends the scan (a dialog hides the box, and the row
  // left is the echo: `confirm-switch-model`).
  const from = composer ? composer.row - 2 : lines.length - 1;
  let boxSkipped = composer !== null;
  for (let i = from; i >= 0; i--) {
    const line = lines[i] ?? "";
    if (PROMPT_ECHO_RE.test(line)) {
      if (isQueuedPromptRow(lines, i)) continue; // B585 (8): a queued prompt below this turn's end
      if (boxSkipped || line.trim().length > 1) return null;
      boxSkipped = true;
      continue;
    }
    const m = CC_DONE_LINE_RE.exec(line);
    if (!m || !m[2]) continue;
    const t = /^(?:(\d+)h\s*)?(?:(\d+)m\s*)?(?:(\d+)s)?$/.exec(m[2].trim());
    if (!t) return null;
    const shownSec = (Number(t[1] ?? 0) * 60 + Number(t[2] ?? 0)) * 60 + Number(t[3] ?? 0);
    const matches = shownSec === Math.floor(spanMs / 1000) || shownSec === Math.round(spanMs / 1000);
    if (!matches) return null;
    const tail = CC_DONE_TAIL_RE.exec(line);
    return { verb: m[1]!, tail: tail ? ` · ${tail[1]!.trim()}` : "" };
  }
  return null;
}

function formatSpan(startedAt: number | null | undefined, now: number): string | null {
  if (startedAt === null || startedAt === undefined) return null;
  if (!Number.isFinite(startedAt) || !Number.isFinite(now)) return null;
  const elapsedMs = now - startedAt;
  if (elapsedMs < 0) return null;
  const elapsedSec = Math.floor(elapsedMs / 1000);
  if (elapsedSec >= 60) return `${Math.floor(elapsedSec / 60)}m ${elapsedSec % 60}s`;
  return `${elapsedSec}s`;
}

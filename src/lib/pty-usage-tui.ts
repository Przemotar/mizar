// T1794 (s847 batch-8) — Claude Code's `/usage` and `/cost` screen, read off the PTY and turned
// into a card the launcher draws itself.
//
// THE CLASS, and why this file exists. `/usage` and `/cost` open ONE Claude-Code-owned full-screen
// report (measured s827 on 2.1.263, re-measured s847 on 2.1.278: the two commands draw the same
// screen). Until this batch the launcher answered both by OPENING THE RAW TERMINAL with a note —
// the one thing the owner's ruling forbids for a CC-owned screen (it must not open the terminal;
// it has to be implemented as a custom UI in the launcher). The
// `/plugin` card (T1778) is the recipe this follows: capture the real screen, parse it, mirror it,
// drive Claude Code's own keys.
//
// THE SCREEN, MEASURED — from a capture, not from memory: audit instance, 2026-09-20, CC 2.1.278,
// the hidden parser buffer at 200x50. Verbatim in `src/lib/tui-fixtures/usage-tui.txt` (/usage)
// and `cost-tui.txt` (/cost, the same screen through the same parser):
//
//     Last 24h · these are independent characteristics of your usage, not a   <- the period line
//     breakdown
//     90% of your usage was at >150k context                                  <- an insight
//      Longer sessions are more expensive even when cached. …                 <- its detail
//     Skills                  % of usage                                      <- a table header
//     /demo-skill                     1%                                      <- a table row
//     d to day · w to week                                                    <- the period switch
//     Usage credits are off · /usage-credits to turn them on
//     Esc to cancel                                                           <- the way out
//
// TWO FACTS THIS PARSER MUST NOT HIDE (instrument honesty):
//   * the report is TALLER than the launcher's 50-row buffer, so what the launcher can see is its
//     BOTTOM. The tab row (`Settings Status Config Usage Stats`) and the per-session tables have
//     scrolled out of the window before the pane ever reads it. The card therefore claims the
//     sections it actually read and says the screen is partial — it does not invent the rest.
//   * this is a REPORT, not a menu: there is no caret to move. The only keys Claude Code offers
//     are the ones printed on the screen (`d to day · w to week`, `Esc to cancel`), so those —
//     and only those — are what the card drives.

import { stripQuoteBar } from "@/lib/pty-auq";
import type { AuqKeyStep } from "@/lib/pty-auq";

/** `d to day · w to week` — the screen's own period switch; one of the two markers (B250 B3: the other is the tab row plus a `% used` bar, since 2.1.303 draws no switch while the breakdown loads). */
const PERIOD_SWITCH_RE = /\bd to day\b.*\bw to week\b/i;

/** B250 B3: a plan-limit bar's right-hand figure (`█████   34% used`). */
const LIMIT_USED_RE = /(\d{1,3}%)\s+used\s*$/i;

/** B250 B3: `r to retry` - offered while the per-model breakdown is unavailable. */
const RETRY_HINT_RE = /\br to retry\b/i;

/** B250 B3: a `Session` block row: `Total cost:            $0.0000`. */
const STAT_ROW_RE = /^([A-Z][\w ()]{1,40}):\s+(\S.*)$/;

/** B250 B3: Claude Code's own state lines under the bars (scanning, unavailable, rate limited). */
const NOTE_RE = /^(?:Scanning|Loading)\b|\b(?:unavailable|rate limited)\b/i;

/** B278: a numbered menu option row (`❯ 1. Yes`, `  2. No`) - the report itself draws none. */
const MENU_OPTION_RE = /^\s*(?:❯\s*)?\d+\.\s+\S/;

/** `Esc to cancel` — Claude Code's own way out, printed at the bottom of the report. */
// B572 (QA run 2026-11-20): Claude Code 2.1.329 ends the report with "Esc to close"; the parser knew
// only "Esc to cancel", so /usage and /cost never became a card. A permission prompt still says
// "Esc to cancel", and the tab row plus a `% used` bar still has to be there (below).
const ESCAPE_HINT_RE = /\bEsc to (?:cancel|close)\b/i;

/** A table header: a title, whitespace, and Claude Code's own `% of usage` column label. */
const TABLE_HEADER_RE = /^\s*(\S.*?)\s{2,}% of usage\s*$/;

/** A table row: a label and a percentage in the right-hand column. */
const TABLE_ROW_RE = /^\s*(\S.*?)\s{2,}(\d+%)\s*$/;

/** An insight headline: `90% of your usage was at >150k context`. */
const INSIGHT_RE = /^(\d+%\s+of your usage\b.*)$/;

/** B280 (2.1.308): a recommendation row under "What's contributing to your limits usage?" - a
 *  share, two or more spaces, then the advice: `89%  Give "general-purpose" subagents a cheaper model`.
 *  The two spaces keep a bare `0% used` bar row (one space) out of it. */
const RECOMMENDATION_RE = /^(\d{1,3}%)\s{2,}(\S.*)$/;

/** B280 (2.1.308): the heading above the recommendation rows, and the caveat line under it. */
const CONTRIBUTING_RE = /^What.s contributing to your\b.*\?$/i;
const APPROXIMATE_RE = /^Approximate\b/i;

/** How far a row is indented (its leading whitespace). */
function indentOf(line: string): number {
  return line.length - line.trimStart().length;
}

/** The period line: `Last 24h · …` / `Last 7d · …`. */
const PERIOD_RE = /^Last\s+(\S+)\b/;

export interface UsageTable {
  title: string;
  rows: Array<{ label: string; value: string }>;
}

export interface UsageInsight {
  /** 1-based position IN THE CARD, always dense. */
  index: number;
  headline: string;
  /** the indented lines Claude Code writes under the headline, joined with a space. */
  detail?: string;
}

/** B250 B3 (2.1.303): one plan-limit bar - `Current session` / `34% used` / `Resets 3:10pm …`. */
export interface UsageLimit {
  label: string;
  /** the percentage as drawn (`34%`) */
  used: string;
  /** Claude Code's own reset line, verbatim, when it draws one */
  resets?: string;
}

export interface UsageTuiScreen {
  /** B323 review: a menu is drawn on the same screen (set by the poller, not the parser): the pane
   *  keeps its "question" though the report itself asks nothing. */
  asks?: boolean;
  /** What Claude Code says the report covers (`24h`, `7d`), or null when that line scrolled off. */
  period: string | null;
  insights: UsageInsight[];
  /** B280 (2.1.308): Claude Code's heading over the insight rows (`What's contributing to your limits usage?`), verbatim. */
  insightsTitle?: string;
  /** B280: the caveat under that heading (`Approximate · sessions on this machine only`), verbatim. */
  insightsNote?: string;
  tables: UsageTable[];
  /** B250 B3: the plan-limit bars at the head of the report (2.1.303). */
  limits: UsageLimit[];
  /** B250 B3: the `Session` block's `Label:  value` rows (cost, durations, tokens). */
  stats: Array<{ label: string; value: string }>;
  /** B585 (19) (2.1.329): the heading Claude Code draws over the stat rows (`Session`). */
  statsTitle?: string;
  /** B585 (19): the stat block comes before the limit bars (`/cost` draws it first, `/usage` last). */
  statsFirst?: boolean;
  /** B250 B3: Claude Code's own state lines (`Scanning local sessions…`, `… unavailable (rate limited …)`). */
  notes: string[];
  /** B250 B3: the screen offers the period switch (`d to day · w to week`). */
  periodSwitch: boolean;
  /** B250 B3: the screen offers `r to retry`. */
  retry: boolean;
  /** The `Usage credits …` line, verbatim, when the screen carries one. */
  credits: string | null;
  /**
   * TRUE whenever a part of the report was not read - its head scrolled away (`topCut`) or its
   * bottom is below the screen (`bottomCut`). The card says so instead of implying it read it all.
   */
  partial: boolean;
  /** The head scrolled out of the buffer (no period line and no tab row read). Absent = false. */
  topCut?: boolean;
  /** B278: the bottom is below the screen - no `Esc to cancel`, the last row is the period switch
   *  with Claude Code's scroll arrow (the full 2.1.308 report is taller than the screen). Absent = false. */
  bottomCut?: boolean;
}

/** The report's own tab row (`Settings  Status  Config  Usage  Stats`), the first row of its head. */
const TAB_ROW_RE = /^\s*Settings\s+Status\s+Config\s+Usage\b/;

/** How many rows above the viewport the parser terminal keeps (PtyLiveStatus `scrollback`): the
 *  report's head scrolls there when the report is taller than the 50-row buffer (T1796). */
export const USAGE_SCROLLBACK_ROWS = 200;

/**
 * T1796 — the rows the usage parser reads, given the scrollback rows followed by the viewport
 * (`viewportStart` = index of the first viewport row). The report is taken from its LAST tab row
 * down, so earlier frames of it and the conversation above are never read; with no tab row
 * anywhere, the viewport alone (the card then says the screen is partial, as before).
 */
export function usageReportLines(all: string[], viewportStart: number): string[] {
  for (let i = all.length - 1; i >= 0; i--) {
    if (TAB_ROW_RE.test(stripQuoteBar(all[i] ?? ""))) return i < viewportStart ? all.slice(i) : all.slice(viewportStart);
  }
  return all.slice(viewportStart);
}

/**
 * Read the `/usage` (= `/cost`) report off a screen. `null` when this is not that screen — the
 * caller then falls through to the other parsers exactly as before.
 *
 * The REQUIRED marker is the period switch (`d to day · w to week`), not `Esc to cancel`: that
 * hint also ends Claude Code's permission prompt (`Esc to cancel · Tab to amend`), and a parser
 * that claimed a permission prompt as a usage report would replace the prompt's card with this
 * one. The AUQ scar (a footer that matched two screens) is not worth paying twice.
 *
 * B250 B3 (2.1.303): the period switch is drawn only once the per-model breakdown has loaded. While
 * it scans, or when it is rate-limited, the screen is the tab row, the plan-limit bars (`Current
 * session` … `34% used`) and `r to retry · Esc to cancel` - and the card never came. The report's
 * own TAB ROW plus a `% used` bar is the second marker: a permission prompt carries neither.
 *
 * B278 P2 (2.1.308): the full report (with "What's contributing to your limits usage?") is taller
 * than the screen, so `Esc to cancel` falls below the fold and the bottom row is the period switch
 * with a scroll arrow. The tab row plus a `% used` bar is therefore enough on its own; only the
 * period-switch marker still needs the Esc hint beside it.
 */
export function parseUsageTui(lines: string[]): UsageTuiScreen | null {
  const clean = lines.map((l) => stripQuoteBar(l ?? "").replace(/\s+$/, ""));
  const escapeHint = clean.some((l) => ESCAPE_HINT_RE.test(l));
  const periodSwitch = clean.some((l) => PERIOD_SWITCH_RE.test(l));
  const tabRow = clean.some((l) => TAB_ROW_RE.test(l));
  const limitBar = clean.some((l) => LIMIT_USED_RE.test(l));
  // B278 P2: without the Esc hint the report must also END the screen at its fold: the last
  // non-empty row is the period switch (2.1.308 draws `d to day · w to week … ↓` there). A /usage
  // screen QUOTED in the conversation (a `cat`, a pasted reply) has the composer or the status line
  // at the bottom instead, and must never be taken for the report (it would hide a permission prompt).
  const lastRow = [...clean].reverse().find((l) => l.trim()) ?? "";
  const atFold = PERIOD_SWITCH_RE.test(lastRow);
  const recognised = escapeHint ? periodSwitch || (tabRow && limitBar) : tabRow && limitBar && atFold;
  if (!recognised) return null;
  // B278: with the Esc hint, it must be the report's own: a menu drawn AFTER the report's last
  // marker (a permission prompt under a quoted /usage screen, `❯ 1. Yes` ... `Esc to cancel`) owns
  // that hint, and the screen belongs to the menu parser.
  let lastMarker = -1;
  clean.forEach((l, i) => {
    if (PERIOD_SWITCH_RE.test(l) || LIMIT_USED_RE.test(l)) lastMarker = i;
  });
  if (escapeHint && clean.slice(lastMarker + 1).some((l) => MENU_OPTION_RE.test(l))) return null;

  let period: string | null = null;
  let credits: string | null = null;
  const insights: UsageInsight[] = [];
  let insightsTitle: string | undefined;
  let insightsNote: string | undefined;
  /** the last insight row's indent: only lines indented DEEPER than it are its explanation */
  let insightIndent = 0;
  /** B315: the column the last recommendation row's advice starts at, while the next line may be
   *  its wrapped tail (only the line right under it, or under an earlier tail); null otherwise */
  let adviceColumn: number | null = null;
  const tables: UsageTable[] = [];
  const limits: UsageLimit[] = [];
  const stats: Array<{ label: string; value: string }> = [];
  let statsTitle: string | undefined;
  let statsFirst = false;
  const notes: string[] = [];
  let retry = false;
  let table: UsageTable | null = null;
  /** the title row above a `% used` bar (`Current session`), until the bar or a blank line */
  let limitTitle: string | null = null;
  let limit: UsageLimit | null = null;

  for (const raw of clean) {
    const line = raw.replace(/\s+$/, "");
    const text = line.trim();
    if (!text) {
      table = null; // a blank line ends a table; Claude Code separates them that way
      adviceColumn = null;
      limitTitle = null;
      limit = null;
      continue;
    }
    // B315 (2.1.309): Claude Code wraps a long recommendation row's advice onto the next line,
    // aligned under the advice's first column (`   11%  Read …md in` / `        parts · …`). That
    // tail is the row's own text: it joins the headline, before any other reading claims it (a
    // tail may say `unavailable` or start with `Last`). Only a line at exactly that column, right
    // under the row, is a tail; any other indent is read as before (B280 review).
    const tailOf: number | null = adviceColumn;
    adviceColumn = null;
    if (tailOf !== null && indentOf(line) === tailOf) {
      const last = insights[insights.length - 1]!;
      last.headline = `${last.headline} ${text}`;
      adviceColumn = tailOf;
      continue;
    }
    if (RETRY_HINT_RE.test(text)) retry = true;
    if (PERIOD_SWITCH_RE.test(text) || ESCAPE_HINT_RE.test(text)) continue;
    if (TAB_ROW_RE.test(line) || /^▔+/.test(text)) continue;

    const used = LIMIT_USED_RE.exec(text);
    if (used && limitTitle) {
      if (!limits.length && stats.length) statsFirst = true;
      limit = { label: limitTitle, used: used[1]! };
      limits.push(limit);
      limitTitle = null;
      continue;
    }
    if (limit && /^Resets\b/i.test(text)) {
      limit.resets = text;
      continue;
    }
    const stat = STAT_ROW_RE.exec(text);
    if (stat && !table) {
      // B585 (19): the unclaimed row right above the first stat row is the block's heading.
      if (!stats.length && limitTitle) statsTitle = limitTitle;
      limitTitle = null;
      stats.push({ label: stat[1]!.trim(), value: stat[2]!.trim() });
      continue;
    }
    // B585 (19): 2.1.329 draws its spinner in front (`✶ Scanning local sessions…`); the line is the note.
    const noteText = text.replace(/^[✀-➿·*]\s+(?=(?:Scanning|Loading)\b)/u, "");
    if (NOTE_RE.test(noteText)) {
      notes.push(noteText);
      continue;
    }

    const periodLine = PERIOD_RE.exec(text);
    if (periodLine && !period) {
      period = periodLine[1]!;
      continue;
    }
    if (/^Usage credits\b/i.test(text)) {
      // The heading line is `Usage credits`; the one that carries the state is the next.
      if (/·|are (on|off)\b/i.test(text)) credits = text;
      continue;
    }

    const header = TABLE_HEADER_RE.exec(line);
    if (header) {
      table = { title: header[1]!.trim(), rows: [] };
      tables.push(table);
      continue;
    }
    const row = TABLE_ROW_RE.exec(line);
    if (row && table) {
      table.rows.push({ label: row[1]!.trim(), value: row[2]! });
      continue;
    }

    if (!insightsTitle && CONTRIBUTING_RE.test(text)) {
      insightsTitle = text;
      continue;
    }
    if (insightsTitle && !insightsNote && !insights.length && APPROXIMATE_RE.test(text)) {
      insightsNote = text;
      continue;
    }
    const insight = INSIGHT_RE.exec(text);
    if (insight) {
      insights.push({ index: insights.length + 1, headline: insight[1]! });
      insightIndent = indentOf(line);
      continue;
    }
    // B280: the 2.1.308 form - the share and the advice, kept as one headline (`89% Give ...`).
    const recommendation = RECOMMENDATION_RE.exec(text);
    if (recommendation) {
      insights.push({ index: insights.length + 1, headline: `${recommendation[1]!} ${recommendation[2]!.trim()}` });
      insightIndent = indentOf(line);
      adviceColumn = insightIndent + text.length - recommendation[2]!.length;
      continue;
    }
    // Not a row of its own: Claude Code indents an insight's explanation under it, deeper than the
    // row (B280 review: every 2.1.308 line is indented by 3, so leading whitespace alone glued any
    // unrecognised line after the recommendation rows onto the last one). Anything else (the
    // period line's wrapped tail, say) is left on the screen, unclaimed.
    if (insights.length && !table && indentOf(line) > insightIndent) {
      const last = insights[insights.length - 1]!;
      last.detail = last.detail ? `${last.detail} ${text}` : text;
      continue;
    }
    // B250 B3: an unclaimed row may be the title of the limit bar drawn under it.
    limitTitle = text;
  }

  if (!insights.length && !tables.length && !limits.length) return null;
  const topCut = period === null && !tabRow;
  const bottomCut = !escapeHint || /↓\s*$/.test(lastRow);
  return {
    period,
    insights,
    ...(insightsTitle ? { insightsTitle } : {}),
    ...(insightsNote ? { insightsNote } : {}),
    tables,
    limits,
    stats,
    ...(statsTitle ? { statsTitle } : {}),
    ...(statsFirst ? { statsFirst } : {}),
    notes,
    periodSwitch,
    retry,
    credits,
    // The tab row is the report's first row: when it was read, nothing above it scrolled away.
    partial: topCut || bottomCut,
    topCut,
    bottomCut,
  };
}

/** `d` — Claude Code's own key for "show the day". One key, CC's own, no Enter. */
export function usageDayPlan(): AuqKeyStep[] {
  return [{ keys: "d", delayMs: 0 }];
}

/** B250 B3: `r` — Claude Code's own retry of the per-model breakdown (`r to retry`). */
export function usageRetryPlan(): AuqKeyStep[] {
  return [{ keys: "r", delayMs: 0 }];
}

/** `w` — the same for the week. */
export function usageWeekPlan(): AuqKeyStep[] {
  return [{ keys: "w", delayMs: 0 }];
}

/** Esc — Claude Code's own way out of the report ("Esc to cancel"). */
export function usageBackPlan(): AuqKeyStep[] {
  return [{ keys: "\x1b", delayMs: 0 }];
}

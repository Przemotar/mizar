// T617: Claude Code's live spinner status (verb + `(Ns · tokens · effort)`), read from the hidden
// xterm buffer. Mirrors Rust `pty_transcript::extract_activity`: the LAST well-formed `(Ns · …)`,
// over-long redraw spans rejected.

import { isCcQueueHint } from "./pty-queue";
import { isPromptRule } from "./prompt-rule";
import type { RenderedMessage } from "./claude-session";

export interface PtyStatus {
  /** claude's real spinner verb, e.g. "Hatching" / "Scampering". null if not parseable. */
  verb: string | null;
  /** parenthetical detail, e.g. "21s · ↓ 2.3k tokens · thinking with xhigh effort". */
  detail: string;
  /** s804: the activity summary, e.g. "Thinking for 8s, reading 2 files". */
  activity?: string | null;
  /** s804: the line under the summary: the running command or the live thinking text. */
  activityDetail?: string | null;
  /** B470: the detail's other rows, one per line, for the preview on click; the row shows only the first. */
  activityDetailRest?: string | null;
  /** B466: `activity` came from the live row's sentence shape, not Claude Code's counter. Known by where
   *  it was read: the words cannot tell ("Reading § 1 of the notes" reads like "Reading 2 files"). */
  activitySentence?: boolean;
  /** B463: when `activity` was last on screen (ms); a sentence is held across the frames between. */
  activitySeenAt?: number;
  /** s839: Claude Code's own progress row (`/compact`), only while it is on screen. */
  compact?: PtyCompactProgress | null;
  /** L16: the TIP line under the spinner. In no transcript: the screen is its only source. */
  tip?: string | null;
  /** T1884: the running tool's description, when the spinner shows a sentence instead of a verb. */
  action?: string | null;
  /** T1884: when `action` was last on screen (ms); it is held across the frames between. */
  actionSeenAt?: number;
  /** T1884: bracketed state tags (`[STREAMING]`), kept out of the row. */
  tags?: string[];
  /** B56: the retry row after a failed API call, e.g. "API error · Retrying in 0s · attempt 2/7". */
  apiRetry?: string | null;
  /** B491: the sentence of a tool whose result landed (its clock cut off): not read as live again. */
  activityDone?: string;
  /** B491 review (2): when it was set (ms); it lapses after `ACTION_HOLD_MS`. */
  activityDoneAt?: number;
}

/** B56 (CC 2.1.289): drawn in place of the spinner - `✻ API error · Retrying in 0s · attempt 2/7`. */
const API_RETRY_RE = /^\s*(?:[\u2700-\u27bf*\u00b7]\s*)?(API [Ee]rror\b.*?\bRetrying\b.*)$/u;

export function extractApiRetry(lines: string[]): string | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = API_RETRY_RE.exec(lines[i] ?? "");
    if (m) return m[1]!.replace(/\s+/g, " ").trim();
  }
  return null;
}

/** T1884: how long the action line survives frames that show the verb instead. */
export const ACTION_HOLD_MS = 4000;

const TAG_RE = /\s*\[([A-Z][A-Z_ ]{2,})\]/g;

function stripTags(s: string | null | undefined, tags: Set<string>): string | null {
  if (s == null) return null;
  const out = s.replace(TAG_RE, (_m, t: string) => {
    tags.add(t.trim());
    return "";
  });
  return out.trim();
}

const isSentence = (s: string | null | undefined): s is string => Boolean(s && /\s/.test(s.trim()));

/**
 * T1884: the spinner line alternates between a verb ("Sketching") and the running tool's
 * description, so one slot blinked. Line 1 keeps the last one-word verb, line 2 the last sentence
 * for `ACTION_HOLD_MS`; a sentence with no verb seen before is the verb. State tags leave the text.
 */
export function mergeStatusFrame(prev: PtyStatus | null, next: PtyStatus | null, now: number): PtyStatus | null {
  if (!next) return null;
  const tags = new Set<string>(prev?.tags ?? []);
  let verb = stripTags(next.verb, tags);
  let action = stripTags(next.action, tags);
  const detail = stripTags(next.detail, tags) ?? "";
  if (isSentence(verb)) {
    action = action ?? verb;
    verb = null;
  }
  let actionSeenAt = action ? now : undefined;
  if (!action && prev?.action && prev.actionSeenAt !== undefined && now - prev.actionSeenAt < ACTION_HOLD_MS) {
    action = prev.action;
    actionSeenAt = prev.actionSeenAt;
  }
  if (!verb && prev?.verb && !isSentence(prev.verb)) verb = prev.verb;
  if (!verb && action) {
    // Nothing to put on line 1 but the sentence: it IS the status (a stop hook, a finalizer).
    verb = action;
    action = null;
    actionSeenAt = undefined;
  }
  // B463: the row's dot blinks and only the dark frames read as a sentence, so one frame in two has
  // none. Held like the action line; a frame with a counter simply replaces it.
  let activity = next.activity;
  let activityDetail = stripTags(next.activityDetail, tags);
  let activityDetailRest = next.activityDetailRest;
  let activitySentence = next.activitySentence;
  // B491: the finished tool's sentence, still drawn for a frame or two, is not live work again
  let activityDone = prev?.activityDone;
  let activityDoneAt = prev?.activityDoneAt;
  if (activityDone !== undefined && (activityDoneAt === undefined || now - activityDoneAt >= ACTION_HOLD_MS)) {
    activityDone = undefined;
    activityDoneAt = undefined;
  }
  if (activityDone !== undefined && activitySentence && activity) {
    if (sentenceKey(activity) === activityDone) {
      activity = null;
      activityDetail = null;
      activityDetailRest = undefined;
      activitySentence = undefined;
    } else {
      activityDone = undefined;
      activityDoneAt = undefined;
    }
  }
  let activitySeenAt = activity ? now : undefined;
  if (
    !activity &&
    prev?.activity &&
    prev.activitySentence &&
    prev.activitySeenAt !== undefined &&
    now - prev.activitySeenAt < ACTION_HOLD_MS
  ) {
    activity = prev.activity;
    activityDetail = prev.activityDetail ?? null;
    activityDetailRest = prev.activityDetailRest;
    activitySentence = true;
    activitySeenAt = prev.activitySeenAt;
  }
  return {
    ...next,
    verb,
    detail,
    action,
    actionSeenAt,
    activity,
    activityDetail,
    activityDetailRest,
    activitySentence,
    activitySeenAt: activity ? activitySeenAt : undefined,
    ...(activityDone !== undefined ? { activityDone, activityDoneAt } : {}),
    tags: [...tags],
  };
}

/** B491: a live sentence without Claude Code's clock (`Printing 1 to 3 · 5s`). */
function sentenceKey(s: string): string {
  return s.replace(/\s·\s[\dhms ]+$/u, "").trim();
}

/**
 * B491 (finding 9): the tool's result landed - the live sentence held across the dot's blink (B463)
 * goes now; it lingered ~2 s after Claude Code had folded it into `Ran 1 shell command`.
 */
export function dropFinishedActivity(prev: PtyStatus | null, now: number = Date.now()): PtyStatus | null {
  if (!prev?.activitySentence || !prev.activity) return prev;
  return {
    ...prev,
    activity: null,
    activityDetail: null,
    activityDetailRest: undefined,
    activitySentence: undefined,
    activitySeenAt: undefined,
    activityDone: sentenceKey(prev.activity),
    activityDoneAt: now,
  };
}

/**
 * B573 (h), QA C01 / C02 (CC 2.1.329): Claude Code keeps its live row `Running 2 shell commands… /
 * ⎿ $ echo one >> note-b.txt` on screen after that command's result is in the transcript (the group
 * stays open for the next call, which may wait for a permission). The pane drew the finished `Ran`
 * row AND that live copy. The shell commands of the current turn, first line each: `done` have their
 * result, `running` not yet; a command also running again (a second call with the same text) is
 * only `running`.
 */
export interface TurnShellCommands {
  done: Set<string>;
  running: Set<string>;
}

export function shellCommandsOfTurn(messages: readonly RenderedMessage[]): TurnShellCommands {
  const done = new Set<string>();
  const running = new Set<string>();
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    // the current turn only: his last prompt ends the walk (a tool-result row is not a prompt, and
    // B573 review: neither is a bubble he typed DURING the turn - queued, dequeued or inserted)
    if (m.role === "user" && !m.midTurn && m.contentBlocks.some((b) => b.type === "text" && b.text.trim())) break;
    if (m.role !== "assistant") continue;
    for (const b of m.contentBlocks) {
      if (b.type !== "tool_use" || (b.toolName !== "Bash" && b.toolName !== "PowerShell")) continue;
      const cmd = typeof b.input?.command === "string" ? firstCommandLine(b.input.command) : "";
      if (!cmd) continue;
      (b.result ? done : running).add(cmd);
    }
  }
  for (const c of running) done.delete(c);
  return { done, running };
}

function firstCommandLine(s: string): string {
  return (s.split(/\r?\n/).find((l) => l.trim()) ?? "").trim();
}

/**
 * B573 (h): the live row whose command line (`$ cmd`) names a finished command is not live work.
 * B858b (qa-run C54 / C42 / C01, 2.1.332): nor is it while that command still runs - the
 * conversation already draws its row ("Running du -sh /usr/share"), and below it the pane drew
 * Claude Code's counter again ("Listing 1 directory · 34s / $ du -sh /usr/share (33s)"). A counter
 * naming a command the conversation draws goes; a sentence is Claude Code's own words (B463) and
 * stays, without the command line its row already shows.
 */
export function withoutDrawnCommand(status: PtyStatus | null, cmds: TurnShellCommands): PtyStatus | null {
  if (!status?.activity || !status.activityDetail || (cmds.done.size === 0 && cmds.running.size === 0)) return status;
  // B858b: Claude Code 2.1.332 ends a long-running command's line with its clock (`$ sleep 20 (45s)`).
  const line = status.activityDetail.trim().replace(/\s*\((?:\d+[hms]\s*)+\)$/u, "");
  const m = /^\$\s+(.+?)\s*(…)?$/u.exec(line);
  if (!m) return status;
  const shown = m[1]!;
  const truncated = Boolean(m[2]);
  // B573 review: a cut line is a prefix of the command it names (`pnpm vitest run a.test.ts…`).
  const names = (cmd: string) => cmd === shown || (truncated && cmd.startsWith(shown));
  const running = [...cmds.running].some(names);
  if (!running && ![...cmds.done].some(names)) return status;
  if (running && status.activitySentence) return { ...status, activityDetail: null, activityDetailRest: undefined };
  return { ...status, activity: null, activityDetail: null, activityDetailRest: undefined, activitySentence: undefined };
}

/** B491 review (2): a new tool started - a sentence it shows is its own, even if worded the same. */
export function forgetFinishedActivity(prev: PtyStatus | null): PtyStatus | null {
  if (prev?.activityDone === undefined) return prev;
  const { activityDone: _d, activityDoneAt: _a, ...rest } = prev;
  return rest;
}

/** s839: Claude Code's own progress row, as it draws it. */
export interface PtyCompactProgress {
  /** CC's label, verbatim, without the ellipsis, e.g. "Compacting conversation". */
  label: string;
  /** e.g. "16s"; null for the first ~16 s, when CC prints no time (MEASURED, see the fixtures). */
  elapsed: string | null;
  /** CC's own percentage, 0-100. */
  percent: number;
  /** filled / total bar cells, so the launcher's bar has the terminal's resolution. */
  filled: number;
  total: number;
}

/**
 * s839: the `/compact` progress row. MEASURED on 2.1.272 at 200x50 (`tui-fixtures/compact-progress*.txt`),
 * two lines:
 *
 *   ✻ Compacting conversation… (17s)        ← label + OPTIONAL elapsed (absent for the first ~16 s)
 *     ▰▰▰▰▰▰▰▱▱▱▱▱▱▱▱▱▱▱▱▱ 17%              ← the bar, then the percentage
 *
 * The bar is the anchor; the label is whatever sits directly above it, never a hardcoded word.
 */
const COMPACT_BAR_RE = /^\s*([▰▱]{4,})\s+(\d{1,3})\s*%\s*$/u;
const COMPACT_LABEL_RE =
  /^[^\p{L}\p{N}]*\s*(\p{Lu}[\p{L} ]{2,48}?)\s*(?:…|\.\.\.)\s*(?:\(([^)]{1,24})\))?\s*$/u;

export function extractCompactProgress(lines: string[]): PtyCompactProgress | null {
  for (let i = lines.length - 1; i >= 1; i--) {
    const bar = (lines[i] ?? "").match(COMPACT_BAR_RE);
    if (!bar) continue;
    const label = (lines[i - 1] ?? "").match(COMPACT_LABEL_RE);
    // A bar with no label row above it is some other meter (a tool's output), not claude's status.
    if (!label) return null;
    const cells = bar[1]!;
    const percent = Number(bar[2]);
    return {
      label: label[1]!.trim(),
      elapsed: label[2]?.trim() ?? null,
      percent: Math.max(0, Math.min(100, percent)),
      filled: (cells.match(/▰/gu) ?? []).length,
      total: cells.length,
    };
  }
  return null;
}

/**
 * s804: the live activity block under the spinner, which the parenthetical does not carry:
 *
 *   ✻ Discombobulating… (18s · ↓ 362 tokens)
 *   Thinking for 8s, reading 2 files, running 2 shell commands · 8s…   ← summary
 *    └ $ sed -n '1,50p' ab_tests/index.md                              ← detail
 *
 * null when the screen has no block, so an idle session never inherits the last turn's activity.
 */
export function extractActivity(lines: string[]): { summary: string; detail: string | null; detailRest?: string; sentence?: true } | null {
  return extractActivityCounter(lines) ?? extractActivitySentence(lines);
}

/**
 * B463 (owner 2026-11-05: "it showed exactly what it is doing"; MEASURED on 2.1.316 and 2.1.318, raw
 * PTY): the live row can also carry a sentence, in the same place as the counter:
 *
 *   ● Concatenate notes in order and verify line counts      <- the dot blinks: often two spaces
 *     ⎿  $ cat note0.txt note1.txt
 *        wc -l note0.txt                                     <- the detail may wrap
 *
 *   ✻ Gitifying… (4m 6s · 5.2k tokens)
 *
 * Words cannot tell it from the model's prose, so it is read by shape, on the dark frames of the dot: a
 * row at column 2 with nothing in column 0, a blank row above it, a `⎿` row under it, and nothing else
 * down to the spinner. A finished row keeps its dot, so it never reads as live.
 */
function extractActivitySentence(lines: string[]): { summary: string; detail: string | null; detailRest?: string; sentence: true } | null {
  let i = lines.length - 1;
  while (i >= 0 && extractStatus(lines[i] ?? "") === null && extractBareStatus(lines[i] ?? "") === null) i--;
  if (i < 2) return null;
  i--;
  while (i >= 0 && !(lines[i] ?? "").trim()) i--;
  const rest: string[] = [];
  while (i >= 0 && !/^\s*⎿/u.test(lines[i] ?? "")) {
    if (!/^ {4,}\S/u.test(lines[i] ?? "")) return null;
    rest.unshift((lines[i] ?? "").trim());
    i--;
  }
  if (i < 1) return null;
  const head = lines[i - 1] ?? "";
  if (!/^ {2}[^\s⎿]/u.test(head) || (lines[i - 2] ?? "").trim()) return null;
  const detail = (lines[i] ?? "").replace(/^[⎿└├─\s]+/u, "").trim();
  if (/^Tip:/.test(detail)) return null;
  // B389: `Bash(sleep 4)` over `⎿  Running…` is a tool's own row, which the conversation shows already.
  if (/^\S+\(/u.test(head.trim()) || /^Running\b/u.test(detail)) return null;
  // B470: the rest is for the preview; Claude Code's key hint is not the work.
  const detailRest = rest.filter((row) => !/^\(ctrl\+/.test(row)).join("\n");
  return { summary: head.trim(), detail: detail || null, ...(detailRest ? { detailRest } : {}), sentence: true };
}

function extractActivityCounter(lines: string[]): { summary: string; detail: string | null } | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = (lines[i] ?? "").trim();
    // B389: `⎿  Running…` is a tool's own row (the conversation shows that tool already), not the
    // summary block; read as one, it put a "Running" line above the spinner each time a command
    // started and took it away when the row grew its timer - the pane jumped a line per command.
    if (line.startsWith("⎿")) continue;
    // Anchored on CC's phrasing, after an optional leading glyph: MEASURED on a byte capture
    // (2026-07-31) the line is `● Thinking for 6s, …`. Narrow, so the model's prose is not matched.
    const m =
      line.match(/^[^\p{L}\p{N}]*\s*(Thinking for\b[^\n]*?)(?:\s*·\s*[\dhms\s]+…?)?$/u) ??
      // s804: also plain activity lines (`● Reading 1 file…`, `● Running …`); the trailing
      // ellipsis keeps the model's prose (`● Reading the boot file.`) out. B766: `● Calling <mcp
      // server>[, running 1 shell command]…` too - without it only the bullet's dark frames read
      // (as B463's sentence) and the line blinked with the bullet.
      line.match(
        /^[^\p{L}\p{N}]*\s*((?:Reading|Searching|Running|Listing|Writing|Editing|Fetching|Creating|Waiting|Thinking|Calling)\b[^\n]*?)\s*…$/u,
      );
    if (!m) continue;
    const summary = m[1].replace(/…$/, "").trim();
    if (!summary) continue;
    // The detail is the next non-empty line; only its leading tree glyph is stripped.
    let detail: string | null = null;
    for (let j = i + 1; j < lines.length && j <= i + 2; j++) {
      const next = (lines[j] ?? "").trim();
      if (!next) continue;
      // CC draws `⎿` (U+23BF), MEASURED; `└` is stripped too. The content stays verbatim.
      const stripped = next.replace(/^[⎿└├─\s]+/u, "").trim();
      // L16: a TIP row is not the work; it has its own field.
      if (/^Tip:/.test(stripped)) break;
      // s846 (CC 2.1.276): the spinner row is drawn directly under the summary; it is the verb, not the detail.
      if (extractBareStatus(next) !== null || extractStatus(next) !== null) break;
      if (stripped) detail = stripped;
      break;
    }
    return { summary, detail };
  }
  return null;
}

/**
 * L16: Claude Code's TIP line, verbatim. MEASURED on two captures
 * (`composer-ghost-2.1.272-61x17-haiku-s841-tmux.raw`, `tui-fixtures/compact-progress.txt`):
 *
 *   ✽ Newspapering…
 *     ⎿  Tip: Use /voice to enable push-to-talk dictation
 *
 * `⎿`, a NO-BREAK SPACE, then `Tip:`. Anchored on the word, not the position. null when no tip
 * is on screen, so a tip never outlives the state that printed it.
 */
export function extractTip(lines: string[]): string | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = (lines[i] ?? "").match(/^[\s⎿└├─]*Tip:\s*(\S.*?)\s*$/u);
    if (m) return m[1]!;
  }
  return null;
}

/** B491 review (7): Claude Code's spinner row - its glyph in column 0 (B389: `· ✢ * ✶ ✻ ✽`), a word. */
const SPINNER_ROW_RE = /^[✀-➿*·] \S/u;

/** The status detail (inner parenthetical). Backward-scan for the last clean `(Ns · …)`. */
export function extractStatus(line: string): string | null {
  let searchEnd = line.length;
  while (true) {
    const close = line.lastIndexOf(")", searchEnd - 1);
    if (close < 0) return null;
    const open = line.lastIndexOf("(", close - 1);
    if (open < 0) return null;
    const seg = line.slice(open + 1, close).trim();
    // "44s", then "1m 18s" / "1h 2m 3s" past a minute (sometimes raw "166s"): matching only
    // "^\d+s" froze the status at 60s.
    const startsWithTime = /^\d+\s?[hms]/.test(seg);
    if (startsWithTime && seg.length <= 90 && /token|effort|interrupt/.test(seg)) {
      return seg.replace(/\s+/g, " ").trim();
    }
    // B491 (finding 7, MEASURED 2.1.319): `(3s · thinking)` and `(5s · thought for 3s)` carry no
    // token count; they were dropped and the row fell back to its own "esc to interrupt". Review (7):
    // only in Claude Code's own shape - its spinner glyph in column 0, the clock as "3s" / "1m 5s"
    // (never "5 minutes"), the phase as its own segment - so a reply's "(5 minutes of thinking)" is not one.
    if (
      seg.length <= 90 &&
      SPINNER_ROW_RE.test(line) &&
      /^\d+[hms](?: \d+[ms])*(?: · |$)/.test(seg) &&
      /(?:^|· )(?:thinking|thought for \d+[hms](?: \d+[ms])*)(?: ·|$)/.test(seg)
    ) {
      return seg.replace(/\s+/g, " ").trim();
    }
    // B394 (MEASURED 2.1.316, fixtures b389 / b390): a hook phase comes BEFORE the clock -
    // "(running Stop hook · 26s · ↓ 436 tokens)", "(running UserPromptSubmit hook · 0s)". The clock
    // leads the detail (statusElapsedMs reads it from the start) and the phase follows it.
    const hook = seg.match(/^(running [A-Za-z]+ hooks?) · (\d+\s?[hms].*)$/);
    if (hook && seg.length <= 120) {
      return `${hook[2]} · ${hook[1]}`.replace(/\s+/g, " ").trim();
    }
    searchEnd = open; // not a clean single-frame status — keep scanning left
  }
}

/**
 * B491 (finding 7): the detail in Claude Code's own order for the row. `extractStatus` puts the clock
 * first (B394: every reader takes the elapsed time from the start), so a hook phase CC draws first,
 * `(running UserPromptSubmit hook · 0s · thought for 2s)`, sat at the end of the pane's row.
 */
export function ccDetailOrder(detail: string): string {
  const m = /^(.*\S) · (running [A-Za-z]+ hooks?)$/.exec(detail);
  return m ? `${m[2]} · ${m[1]}` : detail;
}

/**
 * s837 point 29: the turn's elapsed time from the status detail (`"19s · …"`, `"1m 33s · …"`,
 * `"1h 2m 3s · …"`), in ms; null when it carries no time. A row with its own clock contradicted
 * the terminal ("Cooked for 17s" against 1m 33s).
 */
export function statusElapsedMs(detail: string): number | null {
  const m = detail.match(/^\s*(?:(\d+)\s*h)?\s*(?:(\d+)\s*m)?\s*(?:(\d+)\s*s)?/);
  if (!m) return null;
  const [, h, min, sec] = m;
  if (!h && !min && !sec) return null;
  return ((Number(h ?? 0) * 60 + Number(min ?? 0)) * 60 + Number(sec ?? 0)) * 1000;
}

/** claude's spinner verb, the capitalized word right before the status "(":
 *  "✻ Hatching… (21s · …)" → "Hatching". null if there is none. */
export function extractVerb(line: string): string | null {
  // B242: any letter, not only ASCII - CC's list has "Flambéing" and "Sautéing", read as "ing"
  const m = line.match(/(\p{L}[\p{L}'’-]{2,})…?\s*\(/u);
  return m ? m[1] : null;
}

/** T1884: the whole spinner text between the glyph and the ellipsis, digits allowed, state tags
 *  left in for the merge. */
export function spinnerPhrase(line: string): string | null {
  const m = line.match(/(?:[✀-➿]|^[*·])\s+([A-Z][^…()]{1,120}?)\s*(?:…|\.\.\.)/u);
  return m ? m[1].trim() : null;
}

/** T1884: a bare spinner sentence followed by a state tag (`… [STREAMING]`), which the strict
 *  bare-status shape below does not accept. */
function taggedSpinnerPhrase(line: string): string | null {
  if (!/(?:…|\.\.\.)\s*\[[A-Z][A-Z_ ]{2,}\]/.test(line)) return null;
  const phrase = spinnerPhrase(line);
  const tag = line.match(/\[[A-Z][A-Z_ ]{2,}\]/)?.[0] ?? "";
  return phrase ? `${phrase} ${tag}` : null;
}

/** A bare spinner phrase with no `(Ns · …)` detail, e.g. "✶ Running stop hooks…" (post-turn
 *  states). Anchored on the leading spinner glyph + a trailing ellipsis, so message text (which
 *  starts with a letter) never matches. */
export function extractBareStatus(line: string): string | null {
  // Dingbats glyphs (U+2700–U+27BF: ✢✳✶✻✽); box-drawing (U+2500–U+257F, the input box's "│") is
  // outside the range, so TUI chrome cannot match. B389: the spinner also cycles through `·` and
  // `*` (MEASURED 2.1.316: `· ✢ * ✶ ✻ ✽`), which are not Dingbats; they count only in the row's
  // first column, where Claude Code draws its spinner (prose and tool rows are indented).
  const m = line.match(/(?:[✀-➿]|^[*·])\s+(\p{Lu}\p{L}[\p{L} '’-]{1,40}?)\s*(?:…|\.\.\.)/u);
  if (!m) return null;
  const phrase = m[1].trim();
  return phrase.length >= 3 ? phrase : null;
}

/** s825 F2: Claude Code's HINT inside an empty composer (rotating tip, the `Message @agent` label,
 *  the slash-command hint, CC 2.1.263) is not typed text; it raised a false "unsent text" bar.
 *  Shapes are exact, so a user line starting with the same word stays real. */
export function isInputPlaceholder(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  // Rotating tip: Try "fix lint errors" (straight or typographic quotes).
  if (/^Try\s+["“][^"”]*["”]$/u.test(t)) return true;
  // 2.1.251 background-subagent transcript label: Message @name… / Message @name...
  if (/^Message\s+@[^\s]+\s*(?:…|\.{3})?$/u.test(t)) return true;
  // Slash-command / shortcut hints: Type / for commands, Type @ for files, …
  if (/^Type\s+\S+\s+for\s+\S+(\s+\S+)?\s*(?:…|\.{3})?$/u.test(t)) return true;
  return false;
}

/** s836 point 13: a run of box-drawing glyphs (the input box's rule) read as typed text and fired
 *  the "unsent text" bar. Only box-drawing (U+2500-U+257F), dashes, equals, dots, middots, ellipsis
 *  or whitespace = decoration = an EMPTY composer. Empty input counts too. */
export function isDecorationOnly(text: string): boolean {
  const t = text.trim();
  if (!t) return true;
  return /^[─-╿\s =._·…-]+$/u.test(t);
}

/** The composer prompt line: `❯ ` (CC 2.1.270 writes U+00A0 after the glyph, MEASURED) or `> `.
 *  The capture is the typed text on that row. */
const PROMPT_LINE = /^[\s ]*[❯>][\s ]?(.*)$/u;

/** Strip the vertical box borders a wrapped/redrawn input box can leave on a row. */
function stripBorders(line: string): string {
  return line
    .replace(/^[\s ]*[│┃┆┊|]\s?/u, "")
    .replace(/\s*[│┃┆┊|][\s ]*$/u, "")
    .trimEnd();
}

/**
 * s836 point O: the composer block and the ROW it sits on, so the caller can ask whether it was
 * drawn DIM (`composerContent`). The composer is the LAST rule-delimited block whose first line
 * starts with the prompt char. null = no composer on screen; text "" = present and empty.
 */
export function findComposerBlock(lines: string[]): { row: number; rows: number; text: string; cut?: boolean } | null {
  // B530: a named session's top rule carries its name (`\u2500\u2500\u2500\u2500 greeting bash session \u2500`)
  const isRule = (l: string) => isPromptRule(l);
  for (let i = lines.length - 1; i >= 1; i--) {
    if (!isRule(lines[i] ?? "")) continue;
    const content: string[] = [];
    let j = i - 1;
    for (; j >= 0 && !isRule(lines[j] ?? ""); j--) content.unshift(lines[j] ?? "");
    if (j < 0) return null; // no opening rule above - not a composer box
    const first = content[0] ?? "";
    const m = first.match(PROMPT_LINE);
    if (!m) return null; // last rule-block is not the composer (e.g. a menu) - report nothing
    const row = j + 1; // the index of the prompt line itself
    const head = stripBorders(m[1] ?? "");
    // s836 point 13: chrome only = an empty composer.
    if (isDecorationOnly(head)) return { row, rows: 1, text: "" };
    // s836 point 13: only the prompt line and its wrapped continuation; other rows in the box
    // (chrome, a leaked statusline, a redraw's second prompt row) stop the scan.
    const parts = [head];
    // rows of text after a blank one: a second paragraph, or something drawn there - `text` is not all
    const blank = content.findIndex((l) => !stripBorders(l).trim());
    const cut = blank > 0 && content.slice(blank).some((l) => stripBorders(l).trim() && !isDecorationOnly(stripBorders(l)));
    for (const raw of content.slice(1)) {
      const line = stripBorders(raw);
      if (!line.trim()) break; // a blank row ends the wrapped continuation
      if (isDecorationOnly(line)) break; // chrome, not typed text
      if (PROMPT_LINE.test(line)) break; // a second prompt row = another box frame
      parts.push(line);
    }
    return { row, rows: parts.length, text: parts.join("\n").trim(), ...(cut ? { cut } : {}) };
  }
  return null;
}

/**
 * B150: Claude Code hides its prompt box while a menu or dialog waits, so with a prompt box on
 * screen only the rows below it can be a menu. MEASURED: a reply quoting a dialog footer and ending
 * in a numbered list raised a false "WAITING FOR YOUR ANSWER".
 */
export function rowsBelowComposer(lines: string[]): string[] {
  const box = findComposerBlock(lines);
  // A caret option row (`❯ 1. Yes` under a rule) is a menu, not the prompt box.
  if (!box || NUMBERED_CARET_RE.test(lines[box.row] ?? "")) return lines;
  return lines.slice(box.row + 1);
}
// B301: a dotless option has two spaces or more before its label (`❯ 1  Submit answers`); his own
// `❯ 1 yes, ...` on the prompt row is the prompt box.
export const NUMBERED_CARET_RE = /^\s*[❯>][\s\u00a0]*\d+(?:[.)]\s|[\s\xa0]{2,})/u;

/**
 * s836 point O: what is in the composer, and WHO put it there. MEASURED on 2.1.270
 * (`tests/fixtures/composer-ghost-text-2.1.270.raw`): CC draws its suggestion as
 *
 *   ❯  ESC[2m Try "write a test for <filepath>" ESC[22m
 *
 * i.e. SGR 2 DIM; typed text carries no SGR. Dim, read from the cell attributes, is the
 * discriminator, never the wording. `dimRows[i] === true` = the row's text was dim (`rowIsDimText`).
 */
/** One screen cell, reduced to the two things this rule reads. */
export interface RowCell {
  chars: string;
  dim: boolean;
  /** B16: drawn in a grey foreground (Claude Code's secondary text), dim or not. */
  muted?: boolean;
}

/**
 * B16 (MEASURED on CC 2.1.284): a permission prompt draws the tool's description in
 * `ESC[38;2;153;153;153m`, a truecolour grey, not SGR 2. A grey = equal channels mid-range.
 */
export function isGreyRgb(rgb: number): boolean {
  const r = (rgb >> 16) & 0xff;
  const g = (rgb >> 8) & 0xff;
  const b = rgb & 0xff;
  return Math.max(r, g, b) - Math.min(r, g, b) <= 8 && r >= 80 && r <= 190;
}

/** B408: two frames' per-row verdicts (dim, muted) are the same; no allocation. */
export function sameRowFlags(a: readonly boolean[], b: readonly boolean[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** B16: is this row's text Claude Code's secondary (muted) text - dim or grey, by the dim rule's ratio? */
export function rowIsMutedText(cells: RowCell[]): boolean {
  return rowIsDimText(cells.map((c) => ({ chars: c.chars, dim: c.dim || Boolean(c.muted) })));
}

/**
 * s837 point 36: is this row's TEXT dim (Claude Code's ghost)? MEASURED on the same capture:
 *
 *   ❯·nor  T·DIM r·DIM y·DIM " ·DIM …        (`Try "write a test for <filepath>"`)
 *
 * The caret is drawn before the SGR 2, so the caret and box chrome are not read as text; most of
 * the rest must be dim (`DIM_ROW_RATIO`).
 */
const ROW_CHROME = /^[❯>│┃┆┊|\s ]+$/u;

/**
 * s839 point 13: how much of a row's text must be dim. All-or-nothing failed: MEASURED at 61x17
 * (`tests/fixtures/composer-ghost-2.1.272-61x17.raw`) a repaint left 13 inked cells of the previous
 * frame's `/effort` popover on the ghost row, and the ghost was announced as unsent text. Typed
 * text has no SGR and scores 0; the measured ghost with the smear scores 27/40 = 0.68.
 */
export const DIM_ROW_RATIO = 0.6;

export function rowIsDimText(cells: RowCell[]): boolean {
  let text = 0;
  let dim = 0;
  for (const cell of cells) {
    const chars = cell.chars;
    if (!chars || !chars.trim()) continue;
    if (ROW_CHROME.test(chars)) continue;
    text++;
    if (cell.dim) dim++;
  }
  return text > 0 && dim / text >= DIM_ROW_RATIO;
}

/** The two methods of xterm's `IBufferLine` / `IBufferCell` the sweep below reads. */
export interface SweepCell {
  getChars(): string;
  isDim(): number;
  isFgRGB(): boolean;
  getFgColor(): number;
}
export interface SweepLine {
  length: number;
  getCell(x: number, cell?: SweepCell): SweepCell | undefined;
}

/**
 * B408: `rowIsDimText` and `rowIsMutedText` of one buffer row, counted in place (no cell objects;
 * the poller sweeps every row 10x/s). Same cells, same chrome rule, same ratio; `rowText` is the
 * row's `translateToString(true)`: past twice its length (a wide glyph takes two cells for one
 * code unit) only blank cells remain, which never count.
 */
export function sweepRowAttrs(
  line: SweepLine | undefined,
  rowText: string,
  cellBuf: SweepCell,
  dimRows: boolean[],
  mutedRows: boolean[],
  i: number,
): void {
  let text = 0;
  let dim = 0;
  let muted = 0;
  if (line && rowText !== "") {
    const end = Math.min(line.length, rowText.length * 2);
    for (let x = 0; x < end; x++) {
      const cell = line.getCell(x, cellBuf);
      if (!cell) continue;
      const chars = cell.getChars();
      if (!chars || !chars.trim() || ROW_CHROME.test(chars)) continue;
      text++;
      const d = Boolean(cell.isDim());
      if (d) dim++;
      if (d || (cell.isFgRGB() && isGreyRgb(cell.getFgColor()))) muted++;
    }
  }
  dimRows[i] = text > 0 && dim / text >= DIM_ROW_RATIO;
  mutedRows[i] = text > 0 && muted / text >= DIM_ROW_RATIO;
}

/** `cut` (B891): more text stands under a blank row, so `typed` is only its first paragraph. */
export interface ComposerRead { typed: string | null; suggestion: string | null; cut?: boolean }

export function composerContent(
  lines: string[],
  dimRows?: boolean[],
): ComposerRead {
  const block = findComposerBlock(lines);
  if (!block) return { typed: null, suggestion: null };
  const text = block.text;
  if (!text) return { typed: "", suggestion: null };
  // T1875: CC's "Press up to edit queued messages" hint is neither his text nor a suggestion.
  if (isCcQueueHint(text)) return { typed: "", suggestion: null };
  // s839 point 13: the verdict covers the WHOLE block (prompt row + wrapped rows); any dim row
  // means Claude Code drew it, since typed text carries no SGR on any row.
  const dim = Array.from({ length: block.rows }, (_, i) => dimRows?.[block.row + i] === true).some(
    Boolean,
  );
  // s825 F2: the placeholder list is the fallback for callers with no attributes (a replay, a fixture).
  if (dim || isInputPlaceholder(text)) return { typed: "", suggestion: text };
  return { typed: text, suggestion: null, ...(block.cut ? { cut: true } : {}) };
}

/**
 * s841 point 1: WHO put the text on the composer row. Dim alone was not enough: MEASURED live
 * (2026-09-15) a CC prediction raised the "unsent text" bar while the same bytes replayed offline
 * came out dim (`tests/fixtures/pty-screens/composer-ghost-2.1.272-61x17-haiku-s841-*`).
 *
 * `witnessed` (`stores/ptyWitnessStore`): `true` = the launcher saw him type this text, `false` =
 * something else, `null` = no record. Only `true` keeps the amber bar; anything else becomes the
 * composer's ghost suggestion, which Tab takes.
 */
export function attributeComposer(
  read: ComposerRead,
  witnessed: boolean | null,
): ComposerRead {
  if (!read.typed || !read.typed.trim()) return read;
  if (witnessed === true) return read;
  return { typed: "", suggestion: read.suggestion ?? read.typed };
}

/** Scan screen lines bottom-up; return the first clean {verb, detail} found. */
export function extractStatusFromLines(lines: string[]): PtyStatus | null {
  // s804: the activity block is read alongside the spinner; they carry different facts.
  const activity = extractActivity(lines);
  const activityFields = {
    activity: activity?.summary ?? null,
    activityDetail: activity?.detail ?? null,
    ...(activity?.detailRest ? { activityDetailRest: activity.detailRest } : {}),
    ...(activity?.sentence ? { activitySentence: true } : {}),
  };
  // s839: CC's own progress row wins over every fallback below; it is the most specific status.
  const compact = extractCompactProgress(lines);
  // L16: the tip is read once, for whichever shape answers (CC prints it under the compact row too).
  const tip = extractTip(lines);
  const apiRetry = extractApiRetry(lines);
  if (compact) {
    return { verb: compact.label, detail: compact.elapsed ?? "", activity: null, activityDetail: null, compact, tip };
  }
  // Pass 1: a status WITH the (Ns · …) detail (preferred).
  for (let i = lines.length - 1; i >= 0; i--) {
    const detail = extractStatus(lines[i]);
    if (detail) {
      // T1884: the spinner text may be a sentence (the running tool's description), not a verb.
      const phrase = spinnerPhrase(lines[i]);
      const tagged = taggedSpinnerPhrase(lines[i]);
      return {
        verb: tagged ?? (isSentence(phrase) ? phrase : extractVerb(lines[i])),
        detail,
        ...activityFields,
        tip,
        ...(apiRetry ? { apiRetry } : {}),
      };
    }
  }
  // B56: the retry row replaces the spinner - no verb, no detail, but the session is working.
  if (apiRetry) {
    return { verb: null, detail: "", ...activityFields, tip, apiRetry };
  }
  // Pass 2: a bare spinner phrase with no detail (hooks, finalizing); the row supplies its own
  // elapsed detail.
  for (let i = lines.length - 1; i >= 0; i--) {
    const phrase = extractBareStatus(lines[i]) ?? taggedSpinnerPhrase(lines[i]);
    if (phrase) {
      // `✶ Running stop hooks…` matches both shapes: the block yields so the sentence is not printed twice.
      const duplicate = activity?.summary?.trim() === phrase.trim();
      return {
        verb: phrase,
        detail: "",
        ...(duplicate ? { activity: null, activityDetail: null } : activityFields),
        tip,
      };
    }
  }
  // s804: an activity block with no spinner line still means the session is working.
  if (activity) {
    return { verb: null, detail: "", ...activityFields, tip };
  }
  return null;
}

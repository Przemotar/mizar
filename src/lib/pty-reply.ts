// T1764 / L19 - the assistant reply being PRINTED right now, read from the hidden terminal screen.
// The transcript carries a text block only when COMPLETE (measured s835), so streaming must come from
// the screen; this reads the same buffer `PtyLiveStatus` already fetched.
//
// MEASURED on CC 2.1.274 (raw PTY replayed at 200x50, fixtures `tui-fixtures/stream-reply-*.txt`):
//   * a streaming reply is painted a WHOLE LINE AT A TIME under the echoed prompt; lines already on
//     screen are not rewritten;
//   * the block opens with `⏺ ` in column 1, continuation rows are indented by exactly two spaces;
//   * a fenced code block arrives as INDENTED coloured lines with no backticks, after a blank row,
//     sometimes in one full-screen repaint - so this parser reads the screen now, never diffs frames;
//   * the block ends at the first row neither blank nor indented: the spinner (`✻ Worked for 4s`),
//     the next prompt echo, or a `⎿` tool-result row.
// Not the rendered answer: once the transcript row lands, `StreamView` replaces this fragment.

import { parseChoiceRow } from "./pty-survey";
import { withHardBreaks } from "@/lib/hard-breaks";
import { isTaskNotificationText } from "@/lib/task-notification";

/** CC's assistant bullet in column 1. B43 (MEASURED on Windows, 2.1.287): `●` there, `⏺` on macOS. */
const BULLET_RE = /^[⏺●] /;
/** Its tool-result / detail continuation glyph - never part of a reply's text. */
const RESULT_GLYPH = "⎿";
/** The prompt caret. A prompt ECHO is `caret + space`; the composer is `caret + NBSP` (measured,
 *  `stream-reply-code`). */
const CARET = "❯";

/** The thinking rows Claude Code draws with the same bullet. Never a reply. */
const THINKING_RE = /^(Thinking for|Thought for)\b/;
/** A tool call: `Read(path)`, `Bash(cmd)`, `Task(...)`. The bullet is shared with those too.
 *  B792 (MEASURED on 2.1.334, fixtures web-search-*): the web tools draw a name with a space,
 *  `Web Search("…")`, `Web Fetch(…)`; a name of up to three capitalised words, the bracket right after. */
const TOOL_CALL_RE = /^[A-Z][A-Za-z0-9_]*(?: [A-Z][A-Za-z0-9_]*){0,2}\(/;
/**
 * B52: CC 2.1.28x folds a run of tool calls into ONE summary row under the bullet (`Reading 1 file…
 * (ctrl+o to expand)`, `Thought for 8s, searched for 1 pattern, ran 1 shell command`), and that bullet
 * BLINKS while tools run. A summary row is never reply text.
 */
const EXPAND_HINT_RE = /\(ctrl\+o to expa[a-z]*\)?$/;
const SUMMARY_CLAUSE_RE = /^(?:thought for \d+s|[a-z]+(?:ing|ed)|read|ran|wrote|found)\b[^,]*$/i;
const SUMMARY_COUNT_RE =
  /\b\d+ (?:files?|patterns?|(?:shell )?commands?|director(?:y|ies)|searche?s?|urls?|pages?|lines?|agents?|tasks?|tools?|times?|edits?|memor(?:y|ies))\b/i;
/** B653 (report 2026-11-25-0033; fixture permission-mcp-ruled-2.1.329; MEASURED live on 2.1.332
 *  through `claude attach`: `● Calling slow-mail · 3s…`): a running MCP call under the same blinking
 *  bullet - a whole short row ending in the ellipsis, the hint left off on the pane's path. */
const MCP_CALLING_RE = /^Calling \S[^,;:!?…]{0,40}?(?:…|\.\.\.)$/;
/** B766 (report 2026-12-02-0025: `● Calling magnific, running 1 shell command…` blinked): a running MCP
 *  call folded into a summary row with other tools is a clause with no count, `Calling <server>`. */
const MCP_CLAUSE_RE = /^calling \S+(?: \S+){0,2}$/i;
/** B801: a row's text (its bullet, if any, taken off) is Claude Code's folded tool row. */
export function isToolSummaryText(row: string): boolean {
  return isToolSummaryRow(row.replace(/^\s*[⏺●]\s+/, "").trim());
}
function isToolSummaryRow(head: string): boolean {
  if (EXPAND_HINT_RE.test(head) || MCP_CALLING_RE.test(head)) return true;
  const clauses = head.replace(/(?:…|\.\.\.)$/, "").split(/,\s*/);
  if (clauses.length > 4) return false;
  // Every clause is "<verb> [for] <n> <things>"; prose with a number has more words around it.
  const counted = (c: string) => SUMMARY_CLAUSE_RE.test(c.trim()) && (SUMMARY_COUNT_RE.test(c) || /^thought for \d+s$/i.test(c.trim())) && c.trim().split(/\s+/).length <= 5;
  // An MCP call's clause counts only beside a counted one (a lone `Calling …` is MCP_CALLING_RE's).
  return clauses.some(counted) && clauses.every((c) => counted(c) || MCP_CLAUSE_RE.test(c.trim()));
}

/**
 * B123 (CC 2.1.296): a running tool is drawn as its DESCRIPTION under a blinking bullet
 * (`● Writing "probe" into probe-note.txt`) with the command on a `⎿` row right below. It names no
 * tool, so it is told by its rows: no blank row before a `⎿` row. A reply never has one.
 */
function blockEndsInResult(lines: string[], start: number): boolean {
  for (let i = start + 1; i < lines.length; i++) {
    const row = (lines[i] ?? "").trimEnd();
    if (row === "" || !/^ {2}/.test(row)) return false;
    if (row.trimStart().startsWith(RESULT_GLYPH)) return true;
  }
  return false;
}

/** Is this row the echo of a message the operator sent (as opposed to the composer)? */
function isPromptEcho(line: string): boolean {
  return line.startsWith(`${CARET} `) && line.slice(2).trim() !== "";
}

/**
 * B162 (MEASURED on 2.1.296): a task notification is drawn under the reply bullet - `⏺ Background
 * command "<desc>" completed (exit code 0)` (other heads: `Agent "`, `Remote task "`, `Monitor event:
 * "`). It opens a turn like a prompt echo; the pane draws it from the transcript, so never mirror it.
 */
const NOTICE_HEAD_RE = /^(?:Background command "|Agent "|Remote task "|Monitor event: ")/;
/**
 * B492 (MEASURED on 2.1.319): a Monitor event row is `● Monitor event: tick 6 · <description>` (no
 * quote) and is drawn as the event arrives, also under a reply still streaming. Read as a reply, the
 * newest event was mirrored as the turn's text; as a turn boundary it would blank the reply above
 * it. It is skipped: never reply text, never the end of the turn.
 */
const MONITOR_EVENT_ROW_RE = /^Monitor event: (?!")/;
/** B492 (MEASURED on 2.1.319): `● 2 background agents launched (↓ to manage)` with a `├ …` / `└ …`
 *  row per agent - the subagents tray already shows them; never reply text. Only the whole row:
 *  a reply that begins with the same words goes on past them. */
const AGENTS_LAUNCHED_RE = /^\d+ background agents? launched(?: \(↓ to manage\))?$/;
/** B522 (reports 2026-11-16-0058 / -1032, his shots of Claude Code 2.1.326): while Claude asks the
 *  advisor, Claude Code draws `● Advising using Opus 5.5` - the step's live state, not reply text
 *  (mirrored, it read as the turn's words, again on every frame that drew it). */
const ADVISOR_ROW_RE = /^Advis(?:ing|ed) using (?:Opus|Sonnet|Haiku|Fable|Mythos) [\d.]+$/;
/** B857 (qa-run C15, MEASURED on 2.1.332): after EnterPlanMode Claude Code draws its own status
 *  block under the reply bullet with no `⎿` row - `● Entered plan mode` / `  Claude is exploring and
 *  planning an approach.` The pane draws that step from the transcript (its own plan row); mirrored,
 *  the block sat as the turn's words under that row, and below every later row (the approval, the
 *  next tools) until the turn ended. Its neighbours (B250 A5, 2.1.303) with it. Whole rows only: a
 *  reply that begins with the same words goes on past them. */
const PLAN_STATUS_ROW_RE =
  /^(?:(?:Entered|Exited) plan mode|Updated plan|(?:User (?:approved|rejected) |Approved |Rejected )Claude's plan:?|User declined to answer questions)$/;
/** B857: a bullet row's text (bullet off) is Claude Code's own status, never Claude's words. One
 *  list for the live reply and the question reader (`pty-auq/menu-screen`). */
export function isCcStatusText(head: string): boolean {
  return PLAN_STATUS_ROW_RE.test(head) || AGENTS_LAUNCHED_RE.test(head) || ADVISOR_ROW_RE.test(head);
}
/** B602 (MEASURED on 2.1.330, fullscreen renderer): a wheel turn scrolls Claude Code's own view,
 *  new output does not pull it back, and a pill over the bottom row says so: `Jump to bottom
 *  (ctrl+End) ↓`, or `1 new message (ctrl+End) ↓`. The key is left open (another platform may name
 *  another one). */
const SCROLLED_VIEW_PILL_RE = /(?:Jump to bottom|\d+ new messages?) \([^()]{1,24}\) ↓/;
function isNoticeRow(line: string): boolean {
  return BULLET_RE.test(line) && NOTICE_HEAD_RE.test(line.slice(2));
}

/**
 * The text of the assistant block currently on screen, or `null` when there is none to mirror.
 * `lines` is the full visible screen, top row first.
 */
/** B585 (8, readers audit, QA C42): a prompt Claude Code drew as QUEUED (`⎿  Queued · ctrl+x ctrl+s
 *  to send now` under it) sits BELOW the running turn's reply and is not this turn's prompt. */
export function isQueuedPromptRow(lines: readonly string[], i: number): boolean {
  for (let j = i + 1; j < lines.length && j <= i + 2; j++) {
    const l = lines[j] ?? "";
    if (/^\s*⎿\s+Queued\b/.test(l)) return true;
    if (l.trim()) return false;
  }
  return false;
}

export function extractLiveReply(
  lines: string[],
  styledRow?: (row: number) => string,
  cols?: number,
  /** B492: filled with whether the reply found sits ABOVE a skipped Monitor event row (it may be
   *  the previous turn's finished reply; the caller checks it against the transcript).
   *  B604: `anchor` is filled with the row that opened the turn on this screen (see `ReplyAnchor`). */
  meta?: { aboveEvent: boolean; anchor?: ReplyAnchor },
): string | null {
  if (meta) {
    meta.aboveEvent = false;
    meta.anchor = null;
  }
  // B602: a view scrolled up (fullscreen renderer) shows an earlier turn, not the live one.
  if (lines.some((l) => SCROLLED_VIEW_PILL_RE.test(l))) return null;
  // Only a block BELOW the newest prompt echo (or task notification row, B162) belongs to this turn;
  // the previous answer is still on screen while CC thinks.
  let promptRow = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if ((isPromptEcho(lines[i] ?? "") && !isQueuedPromptRow(lines, i)) || isNoticeRow(lines[i] ?? "")) {
      promptRow = i;
      break;
    }
  }

  // The newest bullet that opens REPLY text; thinking rows, tool calls and summaries share the bullet.
  // B160: such a block is skipped, not the end of the search. MEASURED on 2.1.296: CC writes a text
  // block to the transcript only with the tool call after it, so until then the screen is the only
  // source of the text.
  let bulletRow = -1;
  let skippedEvent = false;
  for (let i = lines.length - 1; i > promptRow; i--) {
    if (!BULLET_RE.test(lines[i] ?? "")) continue;
    const head = (lines[i] ?? "").slice(2).trimEnd();
    if (!head) return null;
    // B125: CC's one-key rating prompt is answered from its own row, never mirrored.
    if (parseChoiceRow(lines[i + 1] ?? "")) return null;
    // B794: the share question has its link on the row between
    if (/^\s*https?:\/\/\S+\s*$/.test(lines[i + 1] ?? "") && parseChoiceRow(lines[i + 2] ?? "")) continue;
    if (MONITOR_EVENT_ROW_RE.test(head)) {
      skippedEvent = true;
      continue;
    }
    if (THINKING_RE.test(head) || TOOL_CALL_RE.test(head) || isToolSummaryRow(head) || isCcStatusText(head)) continue;
    if (blockEndsInResult(lines, i)) continue;
    bulletRow = i;
    break;
  }
  if (bulletRow < 0) return null;
  if (meta) {
    meta.aboveEvent = skippedEvent;
    const opener = promptRow >= 0 ? (lines[promptRow] ?? "") : null;
    meta.anchor = opener === null ? null : isNoticeRow(opener) ? { kind: "notice" } : { kind: "echo", text: opener.slice(2).trim() };
  }
  // B43: text may come with emphasis restored (`styledRow`); structure is read from the plain row.
  const textOf = (i: number) => (styledRow ? styledRow(i) : (lines[i] ?? "")).trimEnd();

  const out = [textOf(bulletRow).replace(BULLET_RE, "")];
  for (let i = bulletRow + 1; i < lines.length; i++) {
    const row = (lines[i] ?? "").trimEnd();
    if (row === "") {
      out.push("");
      continue;
    }
    // A continuation of the block is indented by two spaces (code keeps its own deeper indent).
    if (!/^ {2}\S/.test(row) && !/^ {3,}/.test(row)) break;
    const body = row.slice(2);
    // `⎿` under the bullet is a tool result or the tip line, not reply text.
    if (body.trimStart().startsWith(RESULT_GLYPH)) break;
    // B52: a summary row with its bullet off this frame (`  Reading 1 file…` after a blank row)
    // starts the next block.
    if (out[out.length - 1] === "" && /^ {2}\S/.test(row) && isToolSummaryRow(body.trim())) break;
    // B123: the same for a running tool's description with its bullet off.
    if (out[out.length - 1] === "" && /^ {2}\S/.test(row) && blockEndsInResult(lines, i)) break;
    // B250 B4: with the screen width known, a row Claude Code WRAPPED joins the line before it, so
    // every line left is one Claude Code printed (`screenReplyToMarkdown` keeps those breaks).
    if (cols && out[out.length - 1] !== "" && wrappedInto(lines[i - 1] ?? "", body, cols)) {
      out[out.length - 1] = `${out[out.length - 1]!.trimEnd()} ${textOf(i).slice(2).trimStart()}`;
      continue;
    }
    out.push(textOf(i).slice(2));
  }

  while (out.length > 0 && out[out.length - 1] === "") out.pop();
  const text = out.join("\n").trimEnd();
  return text === "" ? null : text;
}

/**
 * B390 (report 2026-10-23-1730: a long reply showed nothing while it streamed, then all at once).
 * MEASURED on 2.1.316 at 100x30: a reply taller than the rows left above Claude Code's chrome has
 * its bullet row in the scrollback, so the viewport alone never yields it. When the viewport holds
 * no row that opens the turn (a prompt echo or a task notification), every row above it in the
 * scrollback still belongs to this turn, so the reply is read with them; with that row on screen
 * the scrollback is an earlier turn and is never read.
 */
export function replyNeedsScrollback(viewport: string[]): boolean {
  return !viewport.some((l) => isPromptEcho(l) || isNoticeRow(l));
}

/** B390: the live reply from the viewport, else (see `replyNeedsScrollback`) with the rows above it.
 *  `styledRow` takes an index into `[...above, ...viewport]`. */
export function extractLiveReplyAcross(
  viewport: string[],
  readAbove: () => string[],
  styledRow?: (row: number) => string,
  cols?: number,
  meta?: { aboveEvent: boolean; anchor?: ReplyAnchor },
): string | null {
  const above = replyNeedsScrollback(viewport) ? readAbove() : [];
  return extractLiveReply(above.length ? [...above, ...viewport] : viewport, styledRow, cols, meta);
}

/**
 * B604 (his word 2026-11-23, after B602): the row that opened the turn on the screen the reply was
 * read from - his message's echo (its first row), or a task notification row - or null when no
 * such row was on it (the reply's own turn start is off screen).
 */
export type ReplyAnchor = { kind: "echo"; text: string } | { kind: "notice" } | null;

/** Claude Code's stand-ins for an attachment or a long paste in an echo or the input line. */
const PLACEHOLDER_RE = /\[(?:Image|Pasted text)\b[^\]]*\]/;

/** Characters without any whitespace or backslash (Claude Code re-wraps and drops a line's `\`). */
const squeeze = (s: string) => s.replace(/[\s\\]+/g, "");

/**
 * B604: is the screen's turn opener one of the current turn's messages (`turnTexts`: the newest
 * message that opened a turn and every one sent after it, as the pane holds them)? Only then is the
 * reply under it this turn's; otherwise nothing is mirrored and the transcript draws the reply -
 * the worst case is a missing preview, never an earlier turn's text.
 *
 * MEASURED on 2.1.330 (B605): the screen draws a text block whole when it ends, at the moment its
 * transcript record lands - except text before a tool call, whose record waits for the call (12 s
 * before a long Write). That text is all the mirror is for.
 */
export function replyAnchorIsTurn(anchor: ReplyAnchor, turnTexts: ReadonlyArray<string>): boolean {
  if (!anchor) return false;
  if (anchor.kind === "notice") return turnTexts.some(isTaskNotificationText);
  // The words before the first placeholder (an image leads: `[Image #2]Tu cos ...`).
  const head = squeeze(anchor.text.replace(/^(?:\s*\[(?:Image|Pasted text)\b[^\]]*\])+/, "").split(PLACEHOLDER_RE)[0] ?? "");
  if (!head) {
    // Placeholders only: a message with no words (an image alone) or a paste Claude Code folded.
    return turnTexts.some((t) => !squeeze(t) || t.includes("\n") || t.length > 800);
  }
  return turnTexts.some((t) => {
    const words = squeeze(t);
    return words !== "" && (words.startsWith(head) || head.startsWith(words));
  });
}

/** Text as both a screen row and a transcript's markdown read: no markers, table rules or box
 *  glyphs, whitespace collapsed (the screen wraps and draws tables, the transcript does not). */
function plainWords(s: string): string {
  return s
    .replace(/[*_`\\#>|│┃┆┊║┌┐└┘├┤┬┴┼╭╮╰╯═━─-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * B492: a reply found above a Monitor event row may be the previous turn's FINISHED reply (the
 * event opened a new turn under it). It counts as already drawn when its words are one of the
 * newest assistant texts (or part of one) - short replies ("Done.") and table-first replies too,
 * which the first-line check of `replyLandedInTranscript` misses.
 */
export function replyInRecentTranscript(fragment: string | null, recent: ReadonlyArray<string>): boolean {
  if (!fragment) return false;
  const words = plainWords(fragment);
  if (!words) return true;
  return recent.some((t) => plainWords(t).includes(words));
}

/**
 * B587 (QA C41, CC 2.1.329): the live row holds exactly the words of an assistant text this turn's
 * transcript already carries - that record, drawn by the transcript. Covers a short reply ("Hi"),
 * which the first-line rule of `replyLandedInTranscript` leaves out (a head under 8 characters).
 * `turnKeys` are the CURRENT turn's texts as `turnTextKey` makes them (built once per transcript
 * change, not per screen frame), so a new turn's same words still stream.
 */
export function replyIsTurnText(fragment: string | null, turnKeys: ReadonlySet<string>): boolean {
  if (!fragment || turnKeys.size === 0) return false;
  const words = plainWords(fragment);
  return words !== "" && turnKeys.has(words);
}

/** B587: an assistant text as `replyIsTurnText` compares it. */
export function turnTextKey(text: string): string {
  return plainWords(text);
}

/**
 * B250 B4: did the row above end only because the screen ran out of width? Claude Code wraps at
 * word boundaries, so a row that still had room for the next row's first word ended on a newline
 * Claude Code printed. Cells are counted as characters (a wide glyph makes a row look shorter, so
 * a wrap can read as a break; never the other way round).
 */
function wrappedInto(prevRow: string, nextBody: string, cols: number): boolean {
  // B390: a list item opens its own line however full the row above was (MEASURED 2.1.316: three of
  // 45 numbered items were glued to the item before).
  if (/^(?:\d+[.)]|[-*•])\s/.test(nextBody.trimStart())) return false;
  const firstWord = nextBody.trimStart().split(/\s/, 1)[0] ?? "";
  return [...prevRow.trimEnd()].length + 1 + [...firstWord].length > cols;
}

/**
 * Has the transcript caught up with this fragment? Then the markdown render replaces it in the same
 * frame. Compares the FIRST LINE whitespace-collapsed: the screen hard-wraps at 200 columns, so the
 * two are never identical, but the opening words are.
 */
export function replyLandedInTranscript(
  fragment: string | null,
  lastAssistantText: string | null | undefined,
): boolean {
  if (!fragment || !lastAssistantText) return false;
  // B43: the fragment may carry restored emphasis markers, the transcript its own markdown.
  const norm = (s: string) => s.replace(/[*_`\\]/g, "").replace(/\s+/g, " ").trim();
  const head = norm(fragment.split("\n")[0] ?? "");
  if (head.length < 8) return false;
  // Opening words only: the screen wraps where the transcript does not.
  return norm(lastAssistantText).includes(head.slice(0, 60));
}

/** One terminal cell as the styled reader needs it. */
export interface StyledCell {
  chars: string;
  bold: boolean;
  italic: boolean;
}

/**
 * B43 - a screen row back to markdown. CC prints `**bold**` / `*italic*` as SGR attributes with no
 * asterisks, so emphasis is rebuilt from the cells; a literal `*` or `\` is escaped. Leading and
 * trailing spaces stay outside the markers (the reply parser reads the indentation).
 */
export function styledRowText(cells: StyledCell[]): string {
  let out = "";
  let i = 0;
  while (i < cells.length) {
    const { bold, italic } = cells[i]!;
    let run = "";
    while (i < cells.length && cells[i]!.bold === bold && cells[i]!.italic === italic) {
      run += cells[i]!.chars || " ";
      i++;
    }
    const escaped = run.replace(/([*\\])/g, "\\$1");
    const core = escaped.trim();
    if (!core || (!bold && !italic)) {
      out += escaped;
      continue;
    }
    const mark = bold && italic ? "***" : bold ? "**" : "*";
    const lead = escaped.slice(0, escaped.length - escaped.trimStart().length);
    const tail = escaped.slice(escaped.trimEnd().length);
    out += `${lead}${mark}${core}${mark}${tail}`;
  }
  return out.trimEnd();
}

/** Box-drawing characters: Claude Code draws a markdown table with them. */
const BOX_RE = /[─│┌┐└┘├┤┬┴┼╭╮╯╰═║╔╗╚╝╠╣╦╩╬]/;

/** Undo `styledRowText` for text that is shown verbatim (a table in a fenced block). */
function unstyled(line: string): string {
  return line.replace(/\*{1,3}(?=\S)|(?<=\S)\*{1,3}/g, (m, offset: number, all: string) => (all[offset - 1] === "\\" ? m : "")).replace(/\\([*\\])/g, "$1");
}

/**
 * B54 - Claude's message above a question, read as PLAIN rows (`parsePendingAssistantText`), made
 * ready for `LiveReplyFragment`: literal `*` / `\` escaped, CC's quote bar `▌` back to a markdown quote.
 */
/**
 * B365 (reports 2026-10-23-1730, shots): a file the agent sends (`SendUserFile`) streams on Claude
 * Code's screen as its caption under the reply bullet and one row per file -
 * `› [image] ~\work\shots\sketch-b-light.png (234KB)` - and the fragment printed those rows as text;
 * the pictures appeared only when the transcript row landed. The rows are split off here so the
 * fragment can draw the same card the landed row draws.
 */
const SENT_ROW_RE = /^\s*›\s+\[([a-z]+)\]\s+(.+?)\s+\((\d+(?:\.\d+)?\s?[KMG]?B)\)\s*$/i;

export function splitSentFiles(text: string): { prose: string; files: string[] } {
  const files: string[] = [];
  const prose: string[] = [];
  for (const line of text.split("\n")) {
    const m = SENT_ROW_RE.exec(line);
    if (m) files.push(m[2]!);
    else prose.push(line);
  }
  return { prose: files.length ? prose.join("\n").trimEnd() : text, files };
}

export function plainScreenTextToReply(text: string): string {
  return text
    .split("\n")
    .map((line) => line.replace(/[\\*]/g, (c) => `\\${c}`).replace(/^(\s*)▌ ?/, "$1> "))
    .join("\n");
}

/**
 * B43 - the mirrored reply as markdown: lists keep their markers, a box-drawn table keeps its layout
 * in a fenced block. B250 B4: each line is one Claude Code printed (`extractLiveReply` joins its
 * wraps when it knows the width), so a single newline stays a line break, as in Claude Code's own
 * render.
 */
export function screenReplyToMarkdown(text: string): string {
  const out: string[] = [];
  let prose: string[] = [];
  const flush = () => {
    if (prose.length) out.push(withHardBreaks(prose.join("\n")));
    prose = [];
  };
  let inBox = false;
  for (const line of text.split("\n")) {
    const box = BOX_RE.test(line);
    if (box && !inBox) {
      flush();
      out.push("```text");
    }
    if (!box && inBox) out.push("```");
    inBox = box;
    if (box) out.push(unstyled(line));
    else prose.push(line);
  }
  flush();
  if (inBox) out.push("```");
  return out.join("\n");
}

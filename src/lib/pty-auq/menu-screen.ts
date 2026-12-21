// Claude Code's AskUserQuestion menu read off the terminal screen (and its scrollback).
// B83: split out of `lib/pty-auq.ts`; import from `@/lib/pty-auq`.

import { QUOTE_BAR_RE, isFileExcerpt, stripQuoteBar, DIVIDER_RE } from "./screen-text";
import { hintFor, isHintRow, keyHints, movesInList, offers } from "@/lib/cc-key-hints";
import { findComposerBlock } from "@/lib/pty-activity";
import { isPromptRule } from "@/lib/prompt-rule";
import { isCcStatusText, isToolSummaryText } from "@/lib/pty-reply";
import type { AuqOption, AuqMenu, AuqReviewAnswer } from "./types";
import { isChatExitOption } from "./driving";
import {
  DASH_RULE_RE,
  isBarePermissionFooter,
  isPermissionFooter,
  isPermissionPrompt,
  isPermissionQuestion,
  parsePermissionContext,
  parseRuledExcerpt,
  splitPermissionOptionHint,
  toolFromFileQuestion,
  toolFromHookAsk,
  joinWrappedPathOption,
  fileFromQuestion,
} from "./permission";

/**
 * s842 obs 28: "if the card cannot be shown, the pane must at least show the message text and a
 * visible waiting state". A shape `parseAuqMenu` cannot read used to give `null` (= "no menu") and an
 * empty pane. This is the honest minimum from the same screen: NO options (nothing is drivable),
 * the question rows as drawn, and the assistant message above them; the card says to answer it in
 * the terminal.
 */
export function unreadableMenuFromScreen(lines: string[]): AuqMenu | null {
  const menuTop = lines.findIndex((l) => matchOptionRow(l ?? "") !== null);
  if (menuTop < 0) return null;
  // Start a little ABOVE the first option row: the multi-question review screen puts "Review your
  // answers" and "Ready to submit your answers?" there. From the rule CC draws above, or 8 rows up.
  let blockTop = Math.max(0, menuTop - 8);
  for (let i = menuTop - 1; i >= blockTop; i--) {
    if (DIVIDER_RE.test(lines[i] ?? "")) {
      blockTop = i + 1;
      break;
    }
  }
  const rows = lines
    .slice(blockTop, menuTop + 20)
    .map((l) => (l ?? "").trimEnd())
    .filter((l) => l.trim());
  if (!rows.length) return null;
  return {
    header: rows.join("\n"),
    options: [],
    tabTitles: null,
    ...(parsePendingAssistantText(lines, menuTop) ? { pendingText: parsePendingAssistantText(lines, menuTop)! } : {}),
    multiSelect: false,
    source: "unreadable",
  };
}

/**
 * B890 (measured on 2.1.353): a prompt that comes while Claude Code's own input line holds unsent
 * text is drawn without a caret, its key row says `Send or clear your message to answer · ctrl+s to
 * stash`, and the prompt box stays under it. No key answers it until that line is empty. Its rows as
 * drawn, for a card that says so; null unless the prompt box stands right under the row (a reply
 * quoting the words has none there).
 */
const HELD_RE = /^\s*Send or clear your message/i;
export function heldQuestionFromScreen(lines: string[]): AuqMenu | null {
  const box = findComposerBlock(lines);
  if (!box?.text) return null;
  let at = box.row - 2; // the row above the box's opening rule
  // a narrow pane wraps the row; a blank may stand under it
  const lowest = Math.max(0, at - 3);
  while (at >= lowest && !HELD_RE.test(lines[at] ?? "")) at--;
  if (at < lowest) return null;
  // the prompt stands under its own rule: a numbered list in the reply above it is not it
  let top = at - 1;
  while (top >= 0 && !isPromptRule(lines[top] ?? "")) top--;
  const menu = unreadableMenuFromScreen(lines.slice(top + 1, at).filter((l) => !DASH_RULE_RE.test(l)));
  return menu ? { ...menu, held: box.text, heldCut: box.cut } : null;
}

// s825: the PERMISSION prompt (CC 2.1.263) ends with `Esc to cancel · Tab to amend`; outside the
// footer class it read as the last option's description.
// B851: a list that Esc only closes or leaves (/plugin, /sandbox) is no question.
function isMenuFooter(row: string): boolean {
  if (isPermissionFooter(row)) return true;
  const esc = hintFor(row, "esc");
  if (offers(row, { enter: "select" }) && (esc === "cancel" || (esc === null && keyHints(row).some((h) => h.does === "navigate")))) return true;
  // 2.1.339+: the own-text row and a multi-select end in other words: "enter to submit",
  // "enter to confirm", "space to toggle" (fixtures auq-ms-*-2.1.352)
  return esc === "cancel" && movesInList(row) && (["submit", "confirm"].includes(hintFor(row, "enter") ?? "") || hintFor(row, "space") === "toggle");
}
/** B812 (report 2026-12-02-2029): Claude Code 2.1.332 ends the model-switch confirm with this row. It is
 *  the confirm route's bottom (route 3 stays: the question is promoted above its explanation), never
 *  the last option's description. */
const isConfirmFooter = (row: string) => isHintRow(row, 2) && offers(row, { enter: "confirm", esc: "cancel" });

// s825: CC 2.1.263 draws the caret as `❯` (was `>`); both are accepted.
const OPTION_RE = /^(\s*)([>❯]?)\s*(\d+)\.\s+(.*\S)\s*$/;

// s842 obs 25: the SUBMIT row of a multi-question AskUserQuestion (MEASURED on CC 2.1.273):
// `❯ 1  Submit answers`, no dot after the index, so the indices ran [2] and the card vanished at the
// last step. The dot is optional ONLY behind a caret, which keeps numbered prose out. Same capture
// groups as OPTION_RE. B301: without the dot the label sits in its own column, two spaces or more
// after the number (MEASURED: `❯[3G1[6GSubmit answers`); his own text on the prompt row
// (`❯ 1 yes, 3 yes, ...`) has one space and is never an option.
const CARET_OPTION_RE = /^(\s*)([>❯])\s*(\d+)(?:[.)]\s+|\s{2,})(.*\S)\s*$/;

/** I0019: a numbered option row of any Claude Code menu (`❯ 2. Label`): its number, label and caret. */
export function optionRow(line: string): { n: number; label: string; selected: boolean } | null {
  const m = OPTION_RE.exec(line);
  return m ? { n: Number(m[3]), label: m[4]!, selected: m[2] !== "" } : null;
}
/** An option row by either shape (the dotted one first — it is the common case). */
function matchOptionRow(line: string): RegExpMatchArray | null {
  const l = stripQuoteBar(line);
  return l.match(OPTION_RE) ?? l.match(CARET_OPTION_RE);
}

// s825 F9: never part of a question's header: CC's thinking summary and the composer row with the
// user's prompt. One ends the upward header walk.
const HEADER_STOP_RE = /^\s*(?:●\s*)?(?:Thought for|Thinking for)\b|^\s*[❯>]\s/;

const TABBAR_RE = /\[[^\]]*\][^[]*Submit|Submit\s*[→›]|^\s*Ask\s{2,}\S.*\s{2,}Submit\s*$/;
/** 2.1.339+: the block opens with `Ask · Fruit`, or with several questions `Ask  Fruit ✔   Toppings   Submit`. */
const ASK_TOPIC_RE = /^\s*Ask · (\S.*?)\s*$/;
const ASK_TABS_RE = /^\s*Ask\s{2,}(\S.*?)\s{2,}Submit\s*$/;

/** B585 (24a): a single question's header chip, alone on its row (`☐ Fruit`). */
const SINGLE_CHIP_RE = /^\s*[☐☑☒✔✓]\s+([^☐☑☒✔✓←→\d][^☐☑☒✔✓←→]{0,40}?)\s*$/;

/**
 * B11 (CC 2.1.284): options with a `preview` are drawn in TWO columns, the list on the left and a
 * framed preview of the CARET's option on the right:
 *
 *   ❯ 1. Segments like Normal/Debug    ┌──────────────────────┐
 *        (Recommended)                 │ Motion               │
 *     2. Radio list with descriptions  │ ┌────────┬──────┐    │
 *                                      └──────────────────────┘
 *
 * Read row by row, the frame's text glued onto the labels. The panel is found by its outer frame (a
 * `┌` whose column carries `│` down to a `└`); its rows are cut at that column and become the preview.
 */
export function splitPreviewPanel(lines: string[]): { lines: string[]; preview: string | null } {
  for (let top = 0; top < lines.length; top++) {
    const col = lines[top]!.indexOf("┌");
    // A frame at the left edge is a code block or a box in the answer, not a side panel.
    if (col < 12) continue;
    let bottom = -1;
    for (let k = top + 1; k < lines.length; k++) {
      const ch = lines[k]![col];
      if (ch === "└") {
        bottom = k;
        break;
      }
      if (ch !== "│") break;
    }
    if (bottom < 0) continue;
    const out = lines.slice();
    const inner: string[] = [];
    for (let k = top; k <= bottom; k++) {
      const row = lines[k]!;
      out[k] = row.slice(0, col).replace(/\s+$/, "");
      if (k > top && k < bottom) {
        inner.push(row.slice(col + 1).replace(/\s*│\s*$/, "").replace(/^ /, "").replace(/\s+$/, ""));
      }
    }
    while (inner.length && !inner[inner.length - 1]!.trim()) inner.pop();
    return { lines: out, preview: inner.length ? inner.join("\n") : null };
  }
  return { lines, preview: null };
}

/** B11: rows CC draws under the options that are neither an option nor its description. B9 (CC
 *  2.1.284): a multi-select's `Submit` row under the last option; B58 (2.1.289): `Next` on a form of
 *  several questions. Both read as a description before. */
const MENU_CHROME_RE = /^\s*(?:Notes: press n to add notes|Chat about this|Submit|Next|[↑↓] \d+ more lines?)\s*$/i;
// B573 (a) (audit QA C04, 2.1.329): `↑ 81 more lines` under a tall Write prompt's options says
// Claude Code cut the file excerpt above; it read as the description of `No`.

/** B585 (2) (QA C09, 2.1.329): Claude Code's input rule carries the session's name
 *  (`─────── size-shape-questions ─`); a rule all the same, never an option's description. */
const NAMED_RULE_RE = /^\s*─{8,} \S.* ─+\s*$/;

/** The multi-select's button row, the caret elsewhere. */
const BUTTON_ROW_RE = /^\s*(?:Submit|Next)\s*$/;
const SUBMIT_CARET_RE = /^\s*[❯>]\s+(?:Submit|Next)\s*$/;

/** B257 (owner report 2026-10-20 22:32, his PTY capture on 2.1.304, fixture
 *  auq-ms-other-wrapped-onto-submit): an own-text answer longer than the row wraps, and Claude Code
 *  draws the button row over the wrapped part - `❯    Submitworks`, the answer's last word glued on.
 *  The row is the button, found by the place Claude Code draws it (the caret or a space, four spaces,
 *  the word: an option row is `  N.`, a description sits 9 columns in); the tail goes back onto the
 *  answer above it. */
const BUTTON_ROW_WRAPPED_RE = /^(?: {2})?([❯>]| ) {4}(?:Submit|Next)(\S.*)$/;

/** Parse an AUQ menu from raw screen lines. Returns null if the AUQ footer isn't present. */
function extractTabTitles(line: string): string[] | null {
  const ask = ASK_TABS_RE.exec(line);
  if (ask) return ask[1]!.split(/\s{2,}/).map((t) => t.replace(/\s*[✔✓]$/, "").trim());
  const titles = [...line.matchAll(/\[[^\]]*\]\s*([^[\]√]+?)(?=\s*(?:\[|√|→|›|$))/g)]
    .map((m) => m[1].trim())
    .filter((t) => t && !/^submit$/i.test(t));
  if (titles.length) return titles;
  // s825: CC 2.1.263 writes the tab bar with checkbox GLYPHS (`←  ☒ Fruit  ✔ Submit  →`), not `[ ]`.
  const glyphTitles = [...line.matchAll(/[☐☑☒✔✓√]\s*([^☐☑☒✔✓√←→›]+)/g)]
    .map((m) => m[1]!.trim())
    .filter((t) => t && !/^submit$/i.test(t));
  return glyphTitles.length ? glyphTitles : null;
}

/** Claude Code's own marker for the start of an assistant message row. */
const ASSISTANT_MARKER_RE = /^\s*[⏺●]\s+(.*\S)\s*$/;

/** T1755: CC's ECHO of a tool result wears the same `⏺` marker as a message, and on back-to-back
 *  questions the echo of the one just answered sits right above the next menu:
 *
 *    ⏺ User answered Claude's questions:
 *      ⎿  · Which fruit? → Apple
 *    ──────────────────────────────────────
 *     ☐ Colour
 *    Which colour?
 *    ❯ 1. Red
 *
 *  MEASURED (`src/lib/tui-fixtures/auq-back-to-back.txt`, CC 2.1.273): it was taken for Claude's
 *  message. A result echo is never a message. */
const RESULT_ECHO_RE = /^(?:User answered\b|Declined to answer\b|.*answered Claude's questions)/i;

/** The row Claude Code hangs a tool RESULT on (`⎿  · Which fruit? → Apple`). Never message text. */
const RESULT_ROW_RE = /^\s*⎿/;

/** B86: the user's prompt row as Claude Code echoes it - `❯ text` in column 0 (an option row is
 *  indented or numbered, and only ever sits below the menu's top). */
const USER_PROMPT_RE = /^[❯>]\s+(?!\d+[.)]\s)\S/;

/** B86: a tool call's row - `Bash(…)`, `Read(notes/a.md)`, `alpha - search (MCP)(…)`. */
const TOOL_CALL_RE = /^[\w.:-]+(?: - [\w .:-]+?)?(?: \(MCP\))?\(/;

/** B250 A5: the thinking summary row (`Thought for 3s`, `✻ Thinking for 2s`): chrome, not text. */
const THOUGHT_ROW_RE = /^\s*(?:[●✻]\s*)?(?:Thought|Thinking) for \d/;

/** B86: is the `●` block at `markerIdx` a tool call? Its row names a tool, or the block's own rows
 *  (up to the next marker) carry a `⎿` result - a message never does. */
function isToolCallBlock(lines: string[], markerIdx: number, end: number): boolean {
  const text = ASSISTANT_MARKER_RE.exec(lines[markerIdx] ?? "")?.[1] ?? "";
  // B250 A5 (QA run C15, 2.1.303): Claude Code's own status blocks (`● Entered plan mode`) wear the
  // message marker without a `⎿` row. B857: their list is one, in `pty-reply`.
  if (TOOL_CALL_RE.test(text) || isCcStatusText(text.trim())) return true;
  for (let i = markerIdx + 1; i < end && i < lines.length; i++) {
    const raw = lines[i] ?? "";
    if (ASSISTANT_MARKER_RE.test(raw)) return false;
    if (RESULT_ROW_RE.test(raw)) return true;
  }
  return false;
}

/** Claude Code's activity row — a spinner glyph, or an elapsed counter in parentheses. It repaints
 *  on its own several times a second and says nothing about the menu. */
const ACTIVITY_ROW_RE = /^\s*[✻✽✶✢✳✷✵●·*]\s|\(\d+\s*s\b|esc to interrupt/i;

/**
 * s842 obs 25: the part of the screen a MENU parse depends on, normalised. A menu is parsed only
 * from a frame that stopped moving (MEASURED on CC 2.1.273: a mid-repaint parse read "Apred or green
 * fruit" and lost the tab bar). Not the WHOLE screen: CC's activity row ticks a counter while a
 * question is open (`✽ Razzle-dazzling… (10s · thinking)`), so the volatile rows come out and every
 * counter is normalised.
 */
export function menuFrameKey(lines: string[]): string {
  return lines
    .filter((l) => !ACTIVITY_ROW_RE.test(l ?? ""))
    .map((l) => (l ?? "").replace(LONE_END_GLYPH_RE, "").replace(/\d+/g, "#").trimEnd())
    .join("\n");
}

/** B573 (b) (audit QA C06 / C17, 2.1.329): on a screen shifted one column (B571 part 2: the drawing
 *  side wraps at 199 in a 200-column buffer) the first cell of each row lands at the END of the row
 *  above - the spinner glyph of `✻ Waiting for 2 background agents`, the blinking `●` of a pending
 *  tool call. Alone there, ACTIVITY_ROW_RE (glyph at the row's start) misses it, the key changed on
 *  every spinner frame, and a permission card waited for two polls that happened to see the same
 *  glyph - seconds behind Claude Code's prompt. A glyph at a row's end with whitespace before it is
 *  the same volatile cell. */
const LONE_END_GLYPH_RE = /\s[✻✽✶✢✳✷✵●·*]$/;

/**
 * s842 obs 28: the assistant message above the menu, from the SCREEN. Not a bigger `preamble`: that
 * walk stops at the first blank line on purpose (s825 F9: banner, prompt row, `Thought for 1s`).
 * Anchored instead: CC opens every assistant message with `⏺` in column 0, so the block runs from the
 * LAST such marker to the rule above the menu. No marker -> `null`. A message taller than the screen
 * is cut by the terminal, so the caller calls it the visible part.
 */
// B149: the turn's closing row (`✻ Sautéed for 5s · done 11:33 AM`). Claude asks mid-turn; a menu
// below a finished turn is one of CC's own dialogs (`/feedback`).
const TURN_DONE_RE = /·\s*done\s+\d{1,2}:\d{2}/;

export function parsePendingAssistantText(lines: string[], menuTopIdx: number): string | null {
  let markerIdx = -1;
  for (let i = Math.min(menuTopIdx, lines.length) - 1; i >= 0; i--) {
    const raw = lines[i] ?? "";
    if (TURN_DONE_RE.test(raw)) return null;
    // B86: the user's own prompt row opens this turn - a marker above it is an older reply.
    if (USER_PROMPT_RE.test(raw)) break;
    const marker = ASSISTANT_MARKER_RE.exec(raw);
    if (!marker) continue;
    // B86: a tool call (`● Bash(…)` + its `⎿` result) between message and question is CC's output:
    // walk on up. The T1755 echo has a `⎿` row too but must end the walk, so it is checked first.
    if (!RESULT_ECHO_RE.test(marker[1]!) && isToolCallBlock(lines, i, menuTopIdx)) continue;
    // B801: Claude Code's folded tool row (`⏺ Searching for 1 pattern… (ctrl+o to expand)`) blinks its
    // bullet while a permission waits: lit, it is no message either - walk on up
    if (isToolSummaryText(raw)) continue;
    markerIdx = i;
    break;
  }
  if (markerIdx < 0) return null;
  // T1755: the nearest marker is CC's echo of the PREVIOUS answer; anything above is an older turn,
  // so this turn has no message on screen yet.
  const markerText = ASSISTANT_MARKER_RE.exec(lines[markerIdx] ?? "")?.[1] ?? "";
  if (RESULT_ECHO_RE.test(markerText)) return null;
  const out: string[] = [];
  for (let i = markerIdx; i < menuTopIdx && i < lines.length; i++) {
    const raw = lines[i] ?? "";
    // The rule Claude Code draws above the question block ends the message.
    if (i > markerIdx && DIVIDER_RE.test(raw) && raw.trim().length > 8) break;
    // B86: the next marker (a tool call the walk above stepped over) ends it as well.
    if (i > markerIdx && ASSISTANT_MARKER_RE.test(raw)) break;
    // A tool-result row ends it too - the message stops where Claude Code's own output begins.
    if (RESULT_ROW_RE.test(raw)) break;
    // B801: and the folded tool row, its bullet off (`  Searching for 1 pattern…`): it is not message text
    if (i > markerIdx && !(THOUGHT_ROW_RE.test(raw) && !raw.includes(",")) && isToolSummaryText(raw)) break;
    // B55: so does Claude Code's spinner row (`✻ Waiting for 1 background agent to finish`).
    if (i > markerIdx && /^\s*[✀-➿]\s+\S/u.test(raw)) break;
    // B250 A5: the thinking summary between two paragraphs is chrome; the rest goes on.
    if (THOUGHT_ROW_RE.test(raw)) continue;
    const marker = ASSISTANT_MARKER_RE.exec(raw);
    out.push(marker ? marker[1]! : raw.replace(/^ {1,2}/, "").trimEnd());
  }
  // Trailing blanks and the `---` a model likes to end on carry nothing.
  while (out.length && (!out[out.length - 1]!.trim() || /^-{3,}$/.test(out[out.length - 1]!.trim()))) {
    out.pop();
  }
  const text = out.join("\n").trim();
  // One row is the question's own header, which the card already shows — not a message.
  return text.split("\n").filter((l) => l.trim()).length > 1 ? text : null;
}

/**
 * B250 A8: the answers a multi-question form lists on its review step, as Claude Code draws them
 * (`tui-fixtures/auq-review-2.1.284.txt`):
 *
 *   Review your answers
 *
 *    ● Which colour for the header?
 *      → Blue
 *
 *   Ready to submit your answers?
 *
 * `at` = the "Review your answers" row (-1 = not on screen). A question or an answer CC wrapped
 * over several rows is joined back with one space.
 */
export function parseReviewAnswers(lines: string[], optionOneIdx: number): { at: number; answers: AuqReviewAnswer[] } {
  let at = -1;
  for (let i = optionOneIdx - 1; i >= 0 && i >= optionOneIdx - 60; i--) {
    if (/^\s*Review your answers\s*$/i.test(stripQuoteBar(lines[i] ?? ""))) {
      at = i;
      break;
    }
  }
  if (at < 0) return askReview(lines, optionOneIdx);
  const answers: AuqReviewAnswer[] = [];
  let cur: AuqReviewAnswer | null = null;
  let inAnswer = false;
  for (let i = at + 1; i < optionOneIdx; i++) {
    const row = stripQuoteBar(lines[i] ?? "").trim();
    if (!row) continue;
    if (/^Ready to submit/i.test(row)) break;
    const q = /^[●•]\s+(.*\S)$/.exec(row);
    if (q) {
      cur = { question: q[1]!, answer: "" };
      answers.push(cur);
      inAnswer = false;
      continue;
    }
    if (!cur) continue;
    const a = /^→\s*(.*)$/.exec(row);
    if (a) {
      cur.answer = a[1]!.trim();
      inAnswer = true;
    } else if (inAnswer) cur.answer = `${cur.answer} ${row}`.trim();
    else cur.question = `${cur.question} ${row}`;
  }
  return { at, answers: answers.filter((x) => x.answer) };
}

/** The review step of 2.1.339+: under the tab bar a `Fruit:     Apple` row per question, named by its
 *  tab, its wrapped rows and note deeper in (`Note: mango`); `at` = the tab bar's row. */
function askReview(lines: string[], optionOneIdx: number): { at: number; answers: AuqReviewAnswer[] } {
  let at = -1;
  for (let i = optionOneIdx - 1; i >= 0 && i >= optionOneIdx - 60 && at < 0; i--) if (ASK_TABS_RE.test(lines[i] ?? "")) at = i;
  if (at < 0) return { at, answers: [] };
  const titles = extractTabTitles(lines[at]!) ?? [];
  const answers: AuqReviewAnswer[] = [];
  for (const raw of lines.slice(at + 1, optionOneIdx)) {
    const row = stripQuoteBar(raw ?? "").trim();
    const title = titles.find((t) => row.startsWith(`${t}:`));
    const cur = answers[answers.length - 1];
    if (title && answers.length < titles.length && !answers.some((a) => a.question === title)) answers.push({ question: title, answer: row.slice(title.length + 1).trim() });
    else if (row && cur) cur.answer += /^Note: /.test(row) ? ` · ${row}` : ` ${row}`;
  }
  return answers.length ? { at, answers } : { at: -1, answers: [] };
}

/** B250 A1: the row of a bare permission footer (`Esc to cancel`, 2.1.303), the last one on screen;
 *  -1 when the screen has a full footer, a Submit screen, or none of it. */
function barePermissionFooterAt(lines: string[]): number {
  if (lines.some((l) => isMenuFooter(l ?? ""))) return -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (isBarePermissionFooter(lines[i] ?? "")) return i;
  }
  return -1;
}

export function parseAuqMenu(screenLines: string[], opts: { mutedRows?: boolean[] } = {}): AuqMenu | null {
  // B250 A1 (QA run on 2.1.303): a Bash permission prompt ends with a bare `Esc to cancel`. Read
  // from that row it is a permission card only when the block proves it (a permission question
  // under a permission title); anything else is read the way it was before.
  const bare = barePermissionFooterAt(splitPreviewPanel(screenLines).lines);
  if (bare >= 0) {
    const m = parseMenuAt(screenLines, opts, bare);
    if (m) return m;
  }
  return parseMenuAt(screenLines, opts, -1);
}

function parseMenuAt(screenLines: string[], opts: { mutedRows?: boolean[] }, bareFooter: number): AuqMenu | null {
  const panel = splitPreviewPanel(screenLines);
  // B16: row-aligned with `screenLines`; only trusted while the preview split kept the rows.
  const mutedRows = opts.mutedRows && panel.lines.length === screenLines.length ? opts.mutedRows : undefined;
  const lines = panel.lines;
  const bareRoute = bareFooter >= 0;
  // Detected by the footer (question menus) OR the multi-question Submit / Review screen (no footer).
  const hasFooter = bareRoute || lines.some((l) => isMenuFooter(l));
  const isSubmitScreen = lines.some((l) => /Ready to submit|Submit answers/i.test(l));
  // s691: route 3, the CONFIRM menu: short caret menus WITHOUT the footer ("Switch model?"). Only
  // under a TIGHT gate after the walk: a header ending in "?", 2..5 options numbered from 1, a caret.
  const confirmScan = !hasFooter && !isSubmitScreen;

  // Anchor at the footer (the CURRENT menu's bottom); without a footer (Submit screen) anchor at end.
  let anchor = bareRoute ? bareFooter : lines.length;
  for (let i = lines.length - 1; i >= 0 && !bareRoute; i--) {
    if (isMenuFooter(lines[i]!) || (confirmScan && isConfirmFooter(lines[i]!))) {
      anchor = i;
      break;
    }
  }

  // Walk UP from the anchor collecting the option block; STOP at option 1, so a PREVIOUS question's
  // options still on screen are not mixed in (s256).
  const options: AuqOption[] = [];
  let pendingDesc = "";
  let optionOneIdx = -1;
  let caretOnSubmit = false;
  let buttonRow = false;
  let wrappedTail = "";
  for (let i = anchor - 1; i >= 0; i--) {
    const raw = lines[i];
    if (TABBAR_RE.test(raw)) break; // tabbar sits above the options
    const m = matchOptionRow(raw);
    if (m) {
      const idx = parseInt(m[3], 10);
      let label = m[4].trim();
      if (wrappedTail) {
        label = `${label} ${wrappedTail}`;
        wrappedTail = "";
      }
      let checked: boolean | undefined;
      // s825: `✔` (U+2714) is CC 2.1.263's multi-select check; `✓` and `√` too.
      const cb = label.match(/^\[([ xX✓✔√])\]\s*(.*)$/);
      if (cb) {
        checked = cb[1] !== " ";
        label = cb[2].trim();
      }
      // B11: a long label wraps its "(Recommended)" onto the next row, which read as a description.
      const rec = /^\(Recommended\)\s*/i.exec(pendingDesc);
      if (rec) {
        label = `${label} (Recommended)`;
        pendingDesc = pendingDesc.slice(rec[0].length);
      }
      options.push({
        index: idx,
        label,
        selected: m[2] !== "",
        ...(checked !== undefined ? { checked } : {}),
        ...(pendingDesc ? { desc: pendingDesc } : {}),
      });
      pendingDesc = "";
      if (idx === 1) {
        optionOneIdx = i;
        break; // reached the current menu's first option — everything above is stale
      }
      continue;
    }
    if (DIVIDER_RE.test(raw) || NAMED_RULE_RE.test(raw)) continue;
    if (MENU_CHROME_RE.test(stripQuoteBar(raw))) {
      if (BUTTON_ROW_RE.test(raw)) buttonRow = true;
      continue;
    }
    // B39 (MEASURED on 2.1.287, fixture auq-ms-caret-on-submit): a multi-select's Submit row is a
    // caret stop of its own (`❯    Submit`).
    if (SUBMIT_CARET_RE.test(stripQuoteBar(raw))) {
      caretOnSubmit = buttonRow = true;
      continue;
    }
    const wrapped = BUTTON_ROW_WRAPPED_RE.exec(stripQuoteBar(raw));
    if (wrapped && options.length > 0 && !pendingDesc) {
      buttonRow = true;
      if (wrapped[1] !== " ") caretOnSubmit = true;
      wrappedTail = wrapped[2]!.trim();
      continue;
    }
    if (raw.trim()) {
      // B851: the key row under a plan (`ctrl+g to edit in Notepad · <file> · esc to cancel`) and a key
      // of the terminal's own under an option are no description
      if (hintFor(raw, "esc") !== null || (isHintRow(raw) && /^(?:ctrl|shift|alt)\+/.test(keyHints(raw)[0]!.key))) continue;
      // A non-option, non-divider line between options = a description. Multi-select indents them
      // only 2 spaces, so no 4+ space rule (s256).
      const descLine = stripQuoteBar(raw).trim();
      pendingDesc = pendingDesc ? descLine + " " + pendingDesc : descLine;
      continue;
    }
    // blank line: skip
  }

  if (!options.length) return null;
  // B11: the side panel previews the highlighted option.
  if (panel.preview) {
    const sel = options.find((o) => o.selected);
    if (sel && !sel.preview) sel.preview = panel.preview;
  }
  // A live menu always highlights exactly one option; without a caret this is a numbered list in
  // claude's output. B39: a caret on a multi-select's Submit row counts.
  const submitCaret = caretOnSubmit && options.some((o) => o.checked !== undefined);
  if (!options.some((o) => o.selected) && !submitCaret) return null;
  options.reverse(); // walked up → restore top-to-bottom order
  // s829: DRIVABILITY. A click drives the TUI with a caret-RELATIVE move (`auqSelectKeys(target -
  // current)`), so the options must be exactly `1..N` on every route; numbered prose or a cut repaint
  // gave duplicate / gappy indices and the answer went to the wrong row (found by
  // `pty-parsers.property.test.ts`, seed 887598350). A menu we cannot drive safely is null.
  if (!options.every((o, i) => o.index === i + 1)) return null;
  // B514 (report 2026-11-10-1137; MEASURED on 2.1.326, a preview question at 140x45): with a preview
  // panel Claude Code draws "Chat about this" WITHOUT a number under the rule, and Down from the last
  // option puts its caret there ("❯ Chat about this"; the last option keeps its own ❯ drawn). The card
  // offers it as the row after the options, so the parse lists it there, caret included.
  if (panel.preview !== null && !options.some((o) => isChatExitOption(o.label))) {
    for (let i = anchor - 1; i >= 0; i--) {
      const m = /^\s*(❯\s*)?(\S.*?)\s*$/.exec(lines[i] ?? "");
      if (!m || !isChatExitOption(m[2]!) || /^\d+\./.test(m[2]!)) continue;
      const caret = !!m[1];
      if (caret) for (const o of options) o.selected = false;
      options.push({ index: options.length + 1, label: m[2]!, selected: caret });
      break;
    }
  }
  // Confirm-menu gate (route 3): small option sets only — a long numbered list with a stray ">"
  // is prose, not a prompt.
  if (confirmScan && (options.length < 2 || options.length > 5)) return null;

  // Header + tab titles from ABOVE option 1 (skip blanks/dividers; a stale option blocks a clean header).
  let header = "";
  let headerBlocked = false;
  let tabTitles: string[] | null = null;
  const preambleLines: string[] = [];
  /** L15: the rows of the question's own quoted block, in walk order (bottom-up). */
  const quotedRows: string[] = [];
  /** B17: the confirm route's block reached the rule Claude Code draws above a confirm menu. */
  let framed = false;
  const top = optionOneIdx >= 0 ? optionOneIdx : 0;
  for (let i = top - 1; i >= 0; i--) {
    const raw = lines[i];
    // s825 F9: the question's block is what sits between the options and the FIRST blank line or
    // rule above them (else the card carried the banner, the prompt row, `Thought for 1s`);
    // HEADER_STOP_RE ends it too. Route 3 is exempt (blank lines sit BETWEEN its question and
    // explanations). B17 (reproduced on 2.1.284): for route 3 the rule ENDS the block - past it, an
    // echoed numbered user message borrowed a "?" line from the reply and became a card.
    if (confirmScan && DIVIDER_RE.test(raw)) {
      framed = true;
      break;
    }
    if (!raw.trim() || DIVIDER_RE.test(raw)) {
      if (!confirmScan && (header || preambleLines.length || tabTitles)) break;
      continue;
    }
    if (TABBAR_RE.test(raw)) {
      if (!tabTitles) tabTitles = extractTabTitles(raw);
      continue;
    }
    if (matchOptionRow(raw)) {
      headerBlocked = true; // a stale option directly above → no clean header for the current menu
      continue;
    }
    // checked AFTER the option branch: a caret'd option line starts with the same glyph.
    if (HEADER_STOP_RE.test(raw) || ASK_TOPIC_RE.test(raw)) break;
    // The first plain line above the options = the question; further ones = claude's PREAMBLE for
    // this turn (not in the JSONL while paused, s256). L15: the quote bar is chrome.
    const text = stripQuoteBar(raw).trim();
    // ...and the bar marks the question's own block: MEASURED at 71 columns, CC wraps a long
    // question over four rows, each opened with the bar - joined back into one. Only the block that
    // TOUCHES the options is the question: the permission prompt quotes its Bash command the same way
    // three rows higher (`tui-fixtures/permission-prompt.txt`).
    if (!headerBlocked && !header && preambleLines.length === 0 && QUOTE_BAR_RE.test(raw)) {
      quotedRows.push(text);
      continue;
    }
    if (!headerBlocked && !header) header = text;
    else if (!headerBlocked && preambleLines.length < 8) preambleLines.push(text);
  }
  if (quotedRows.length) {
    // walked bottom-up, so the block reads correctly only reversed; a wrap point is a word break
    // (Claude Code wraps on spaces - the rows above end on whole words), hence one space.
    header = quotedRows.slice().reverse().join(" ").replace(/\s+/g, " ").trim();
  }

  // s839 point 10: the MULTI-QUESTION tab bar when a blank line separates it from the question.
  // MEASURED on 2.1.272 at 200x50 (`src/lib/tui-fixtures/auq-multi-question.txt`):
  //
  //   ←  [x] Focus  [x] Autonomy  [x] Output  [v] Submit  ->   <- tab bar
  //   <blank>
  //   What would you like to work on in this session?          <- question header
  //   <blank>
  //   > 1. Write new code
  //
  // The header walk stops at the first blank line, so the bar (TABBAR_RE) is looked up on its own
  // in a bounded window above the options.
  // B250 A8: the review step lists every answer between the tab bar and its question.
  const review = isSubmitScreen && optionOneIdx >= 0 ? parseReviewAnswers(lines, optionOneIdx) : { at: -1, answers: [] };
  if (!tabTitles) {
    const reach = review.at >= 0 ? Math.min(top - 12, review.at - 4) : top - 12;
    for (let i = top - 1; i >= 0 && i >= reach; i--) {
      const raw = lines[i] ?? "";
      if (!TABBAR_RE.test(raw)) continue;
      tabTitles = extractTabTitles(raw);
      break;
    }
  }

  // B585 (24a) (QA C07 / C12, 2.1.329): a single question's header chip has no Submit beside it
  // (` ☐ Fruit`, a blank row, `Which fruit?`), so TABBAR_RE never sees it; it is the question's topic.
  let topic: string | undefined;
  if (!tabTitles && !confirmScan) {
    for (let i = top - 1; i >= 0 && i >= top - 6; i--) {
      // Review fix: the rule Claude Code draws above the question block ends the search - a chip
      // above it belongs to something older on the screen.
      if (DIVIDER_RE.test(lines[i] ?? "") && (lines[i] ?? "").trim()) break;
      const row = stripQuoteBar(lines[i] ?? "");
      const chip = SINGLE_CHIP_RE.exec(row) ?? ASK_TOPIC_RE.exec(row);
      if (chip) {
        topic = chip[1]!.trim();
        break;
      }
    }
  }

  // Route 3, part 2: SOME line of the block must ASK ("Switch model?"); explanations sit between it
  // and the options, so it is found and PROMOTED to the header.
  if (confirmScan) {
    if (!framed) return null; // B17: no rule above = not a confirm menu Claude Code drew
    const all = [header, ...preambleLines];
    const qIdx = all.findIndex((l) => l.trim().endsWith("?"));
    if (qIdx === -1) return null;
    if (qIdx > 0) {
      const rest = all.filter((_, i) => i !== qIdx);
      header = all[qIdx]!;
      preambleLines.length = 0;
      preambleLines.push(...rest.filter(Boolean));
    }
  }
  // B585 (2) (QA C09, 2.1.329): the review list has no blank row between its answers, so the walk
  // above read it as the question ("→ Square") and its preamble. On the review step the only
  // question is 2.1.284's "Ready to submit your answers?"; the list is `review`.
  if (review.at >= 0) {
    header =
      lines
        .slice(review.at + 1, top)
        .map((l) => stripQuoteBar(l ?? "").trim())
        .find((l) => /^Ready to submit/i.test(l)) ??
      // Review fix: 2.1.329 asks nothing in words; its title names the step for the sidebar line
      // and the toast (the card draws it as its eyebrow, not again as the question).
      "Review your answers";
    preambleLines.length = 0;
  }
  const preamble = preambleLines.length ? preambleLines.reverse().join("\n") : undefined;
  const multiSelect = options.some((o) => o.checked !== undefined);
  // s842 obs 28: the message above the menu (nowhere else while the turn is paused).
  // B250 A8: on the review step the answer list (`● question / → answer`) is not a message.
  const pendingText = parsePendingAssistantText(lines, review.at >= 0 ? review.at : top) ?? undefined;
  // T1853: CC's permission prompt shares this shape but is not a question: it is marked, gets no
  // "Chat about this" row, and its card shows what is approved.
  if (!confirmScan && optionOneIdx >= 0 && isPermissionPrompt(lines, anchor, header)) {
    const permission = parsePermissionContext(lines, optionOneIdx, mutedRows);
    // B250 A19: the card offers "Tab to amend" only where Claude Code's footer does (2.1.303's
    // Bash prompt has none).
    if (lines.slice(optionOneIdx).some((l) => hintFor(l ?? "", "tab") === "amend")) permission.amend = true;
    // B261 (f): a tall file prompt's title is off screen; its question and excerpt rule name it.
    if (!permission.tool) {
      permission.tool = toolFromFileQuestion(lines, optionOneIdx, header);
      if (permission.tool) permission.titleOffScreen = true;
      // B585 (6): and the file it names, so the card and the sidebar say "Create long.txt".
      if (permission.tool && !permission.command) permission.command = fileFromQuestion(header);
    }
    // B606: a hook's 'ask' row names the tool whose title scrolled off.
    if (!permission.tool) {
      const hook = toolFromHookAsk(lines, optionOneIdx);
      if (hook)
        Object.assign(permission, hook, {
          titleOffScreen: true,
          description: permission.description ?? hook.description,
          reason: permission.reason ?? hook.reason,
        });
    }
    // B250 A1: the bare footer proves nothing alone - a permission question and its title must.
    if (bareRoute && (!isPermissionQuestion(header) || !permission.tool)) return null;
    // B250 A12: the excerpt between CC's two `╌` rules, without them; else the walked rows minus
    // any rule row (a tall Write has only its bottom rule on screen).
    const walked = preamble
      ?.split("\n")
      .filter((l) => !DASH_RULE_RE.test(l))
      .join("\n");
    const ruledExcerpt = parseRuledExcerpt(lines, optionOneIdx);
    const excerpt = ruledExcerpt ?? (walked && isFileExcerpt(walked) ? walked : null);
    return {
      header,
      // B90: a hint glued to an option label after " · " (2.1.295) is its description.
      options: options.map(joinWrappedPathOption).map(splitPermissionOptionHint),
      tabTitles: null,
      // title / command / description live in `permission`; only a file excerpt (Write / Edit)
      // stays here, drawn as a mono block (T1849).
      ...(excerpt ? { preamble: excerpt } : {}),
      // B585 second review (D): both rules were on screen - the excerpt is the whole file.
      ...(ruledExcerpt ? { excerptWhole: true } : {}),
      pendingText,
      multiSelect: false,
      source: "permission",
      permission,
    };
  }
  if (bareRoute) return null;
  const hasChatRow = options.some((o) => isChatExitOption(o.label));
  return {
    header,
    options,
    tabTitles,
    ...(topic && topic !== header ? { topic } : {}),
    preamble,
    pendingText,
    multiSelect,
    // with no chat row under it (2.1.339+) the button is the one way out of a multi-select: the driver
    // goes to it from the last option
    ...(multiSelect && buttonRow && !hasChatRow ? { buttonRow: true } : {}),
    // B883: the key row in lower case (2.1.341+) with no chat row above it: there is none
    ...(!hasChatRow && /\besc to cancel\b/.test(lines[anchor] ?? "") ? { noChatRow: true } : {}),
    ...(review.answers.length ? { review: review.answers } : {}),
  };
}

/**
 * T1832: a question TALLER than the pane pushes its header, option 1 and the caret into the
 * scrollback. The viewport (it shows the footer) decides WHETHER a menu is open; the rows directly
 * above it complete it. `above` = the scrollback rows above the viewport, oldest first.
 */
/** How far above the viewport a tall question is looked for (rows); the xterm keeps 200. */
export const AUQ_SCROLLBACK_ROWS = 80;

export function parseAuqMenuWithScrollback(viewport: string[], above: string[]): AuqMenu | null {
  const direct = parseAuqMenu(viewport);
  // T1853: a long command pushes a permission prompt's title above the viewport; the rows above
  // complete it, else the viewport's menu stands.
  if (direct?.source === "permission" && !direct.permission?.tool && above.length) {
    const full = parseAuqMenu([...above, ...viewport]);
    return full?.source === "permission" && full.permission?.tool ? full : direct;
  }
  if (direct || above.length === 0) return direct;
  if (!viewport.some((l) => isMenuFooter(l) || isBarePermissionFooter(l))) return null;
  return parseAuqMenu([...above, ...viewport]);
}

/** B40: how far above the viewport the message before a question is looked for. */
export const PENDING_TEXT_SCROLLBACK_ROWS = 300;

/**
 * B40: the message right before a question. MEASURED on 2.1.287 (fixture
 * auq-long-reply-viewport-2.1.287): while the question waits the transcript holds no assistant
 * record, so the screen is the only copy, and a long reply starts in the scrollback. Only a missing
 * `pendingText` is completed from the rows above.
 */
export function withPendingTextFromScrollback(menu: AuqMenu | null, viewport: string[], above: string[]): AuqMenu | null {
  if (!menu || menu.pendingText || menu.source || above.length === 0) return menu;
  const full = parseAuqMenu([...above, ...viewport]);
  if (!full?.pendingText || full.header !== menu.header) return menu;
  return { ...menu, pendingText: full.pendingText };
}

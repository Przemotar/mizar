// Claude Code's permission prompt read off the screen: what it asks, from which agent, the stack.
// B83: split out of `lib/pty-auq.ts`; import from `@/lib/pty-auq`.

import { QUOTE_BAR_RE, stripQuoteBar, DIVIDER_RE } from "./screen-text";
import { hintFor, isHintRow, offers, withoutTrailingHint } from "@/lib/cc-key-hints";
import type { PermissionContext, PermissionStack } from "./types";

/** T1853: the footer Claude Code prints under a permission prompt (an AskUserQuestion footer says
 *  "Enter to select"), or the question a permission prompt asks. */
export const isPermissionFooter = (row: string): boolean => offers(row, { tab: "amend", esc: "cancel" });

const PERMISSION_QUESTION_RE = /^Do you want to (?:proceed|make this edit|create|allow)\b/i;

/** B250 A1 (QA run on 2.1.303): a Bash prompt's footer lost `Tab to amend` and reads `Esc to
 *  cancel` alone, or with Claude Code's other hints after ` · ` (`Esc to cancel · ctrl+x ctrl+k
 *  twice to stop background agents`). Alone it says nothing about the menu above it, so it counts
 *  only for a block that asks a permission question under a permission title (`parseAuqMenu`). */
export const isBarePermissionFooter = (row: string): boolean =>
  isHintRow(row) && offers(row, { esc: "cancel" }) && hintFor(row, "enter") === null && !isPermissionFooter(row);

/** B250 A1: does the menu's question read as a permission prompt's ("Do you want to proceed?"). */
export function isPermissionQuestion(header: string): boolean {
  return PERMISSION_QUESTION_RE.test(header.trim());
}

/** B261 (f) (QA re-run on 2.1.306, case C04): a tall Write / Edit prompt pushes its title row
 *  (`Create file`) above the screen; what is left is the file excerpt's bottom `╌` rule, the
 *  question and a bare `Esc to cancel`. The question names the tool then - only under that rule. */
/** B606 (report 2026-11-24-1107, 2.1.331): a PreToolUse hook's 'ask' puts "Hook PreToolUse:<tool>
 *  requires confirmation for this tool:" above the question; with a long MCP description the title
 *  rows scroll off ("↑ N more lines"), and this row is what still names the tool. */
export function toolFromHookAsk(
  lines: string[],
  optionOneIdx: number,
): Pick<PermissionContext, "tool" | "description" | "reason"> | null {
  for (let i = optionOneIdx - 1; i >= 0 && i >= optionOneIdx - 12; i--) {
    // any hook event's ask (the event name is not spelled here: the manifest owns that list)
    const m = /\bHook [A-Za-z]+:(\S+) requires confirmation\b/.exec(lines[i] ?? "");
    if (!m) continue;
    // the hook's words: its row down to the question, Claude Code's `│` rail dropped
    const rows: string[] = [];
    for (let j = i; j < optionOneIdx && !/^\s*Do you want to proceed\?/.test(lines[j] ?? ""); j++) {
      const t = (lines[j] ?? "").replace(/^\s*│\s?/, "").trim();
      if (t) rows.push(t);
    }
    const reason = rows.join(" ") || null;
    const mcp = /^mcp__(.+?)__(.+)$/.exec(m[1]!);
    if (mcp) return { tool: "Tool use", description: `${mcp[1]} — ${mcp[2]} (MCP)`, reason };
    return { tool: m[1] === "Bash" ? "Bash command" : m[1]!, description: null, reason };
  }
  return null;
}

export function toolFromFileQuestion(lines: string[], optionOneIdx: number, header: string): string | null {
  const tool = /^Do you want to create\b/i.test(header.trim())
    ? "Create file"
    : /^Do you want to make this edit\b/i.test(header.trim())
      ? "Edit file"
      : null;
  if (!tool) return null;
  for (let i = optionOneIdx - 1; i >= 0 && i >= optionOneIdx - 4; i--) {
    if (DASH_RULE_RE.test(lines[i] ?? "")) return tool;
  }
  return null;
}

/** B585 (6): the file a Write / Edit question names ("Do you want to create long.txt?" -> "long.txt"). */
export function fileFromQuestion(header: string): string | null {
  const m = /^Do you want to (?:create|overwrite|make this edit to)\s+(.+?)\?\s*$/i.exec(header.trim());
  return m ? m[1]!.trim() : null;
}

/** "Bash command · from the ui-worker agent" */
const PERMISSION_AGENT_RE = /^(.*?)\s*·\s*from the (.+?) agent\s*$/i;

/** A title row when no rule above the prompt is on screen. */
// B585 third review: case-sensitive and anchored to Claude Code's own title rows - the exact words
// at the row's start, then only an asker and a stack count - so "bash command -v node" inside a
// tall command is no title.
const PERMISSION_TITLE_RE =
  /^\s*(?:Bash command|PowerShell command|Edit file|Edit notebook|Create file|Write file|Overwrite file|Read file|Fetch|Web fetch|Web search|Tool use)(?:\s*·\s*from the \S.* agent)?(?:\s+\d+ of \d+)?\s*$/;

/** B70: several prompts waiting at once - Claude Code 2.1.286+ ends the title row with `1 of 3`,
 *  right-aligned (measured on 2.1.291, three subagents asking together). */
const PERMISSION_STACK_RE = /\s+(\d+) of (\d+)$/;

/** The title row without its stack count, and the count when it is a real one (1 <= n <= total, total >= 2). */
function splitPermissionStack(drawn: string): { title: string; stack: PermissionStack | null } {
  const row = withoutTrailingHint(drawn);
  const m = row.match(PERMISSION_STACK_RE);
  if (!m) return { title: row, stack: null };
  const index = Number(m[1]);
  const total = Number(m[2]);
  if (total < 2 || index < 1 || index > total) return { title: row, stack: null };
  return { title: row.slice(0, m.index).trim(), stack: { index, total } };
}

export function isPermissionPrompt(lines: string[], anchor: number, header: string): boolean {
  return isPermissionFooter(lines[anchor] ?? "") || PERMISSION_QUESTION_RE.test(header.trim());
}

function indentOf(line: string): number {
  return line.length - line.trimStart().length;
}

// B585 (11) + the coordinator's decision after three security reviews: the screen path never joins
// command rows - every break Claude Code drew stays "\n". The screen cannot tell a cut word from a
// new command line (no denylist of command words is complete: "/bin/rm", "xargs rm", "./deploy.sh",
// "Remove-Item"), so a join could turn two commands into one. The card's mono box wraps a long row
// visually; the call's own whole text comes only from a proven witness.

/** B55: a `╌` rule row inside a permission prompt. */
export const DASH_RULE_RE = /^\s*╌{3,}\s*$/;

/**
 * B250 A12: the file excerpt of a Write / Edit prompt, as Claude Code draws it between two `╌`
 * rules above the question (`tui-fixtures/permission-edit-2.1.303.txt`). The rules are chrome:
 * kept in the excerpt they wrapped into rows of dashes on the card. The rows keep their alignment
 * (common indent removed). `null` = no ruled, numbered excerpt on screen (a tall Write pushes its
 * top rule off the screen; the caller keeps its own rows then).
 */
export function parseRuledExcerpt(lines: string[], optionOneIdx: number): string | null {
  const rules: number[] = [];
  for (let i = optionOneIdx - 1; i >= 0 && i >= optionOneIdx - 200 && rules.length < 2; i--) {
    const raw = lines[i] ?? "";
    if (DASH_RULE_RE.test(raw)) rules.push(i);
    else if (DIVIDER_RE.test(raw) && raw.trim().length > 8) break; // the rule above the whole prompt
  }
  if (rules.length < 2) return null;
  const rows = lines.slice(rules[1]! + 1, rules[0]!).map((l) => stripQuoteBar(l ?? "").trimEnd());
  const filled = rows.filter((l) => l.trim());
  if (filled.length < 2 || !filled.every((l) => /^\s*\d+(?:\s|$)/.test(l))) return null;
  const ind = Math.min(...filled.map(indentOf));
  const out = rows.map((l) => l.slice(ind));
  while (out.length && !out[0]!.trim()) out.shift();
  while (out.length && !out[out.length - 1]!.trim()) out.pop();
  return out.join("\n");
}

/** B90: Claude Code 2.1.295's advert above the description (`Tip: auto mode handles these prompts
 *  for you - choose "switch to auto mode" below`). It is CC talking about itself, not the tool
 *  call - the card offers the option it points at, so the row never reaches the description. */
const PERMISSION_TIP_RE = /^\s*Tip:\s/;

/** B585 (15): a bracketed key hint closing an option label: "(shift+tab)", "(ctrl+e)", "(esc)".
 *  Review (9): only a modifier+key chord or "(esc)" - a bare "(cmd)" or "(tab)" may be the label's words. */
const KEY_HINT_RE = /\s*\((?:(?:shift|ctrl|alt|option|cmd|meta)(?:\+[\w-]+)+|esc)\)\s*$/i;

/** B90: the option 2.1.295 adds, `Yes, and switch to auto mode · auto mode handles these prompts
 *  for you` - the part after ` · ` is a hint, drawn as the option's description. */
export function splitPermissionOptionHint<T extends { label: string; desc?: string }>(raw: T): T {
  // B585 (15): Claude Code's key hint at a label's end ("... for this session (shift+tab)") is a
  // terminal key; the card's row is clicked or picked by its number, so the hint goes.
  const option = KEY_HINT_RE.test(raw.label) ? { ...raw, label: raw.label.replace(KEY_HINT_RE, "") } : raw;
  if (option.desc) return option;
  const at = option.label.indexOf(" · ");
  if (at <= 0) return option;
  return { ...option, label: option.label.slice(0, at).trim(), desc: option.label.slice(at + 3).trim() };
}

/** B55: Claude Code's countdown under a prompt in a session nobody attends (2.1.289). */
const AUTO_DENY_RE = /^\s*⚠?\s*(Claude Code will automatically deny this request\b.*)$/;

/**
 * B55 (owner reports 2026-10-05 06:56 and 10:47) - Claude Code 2.1.289 draws a permission prompt
 * in sections: the description right under the title, the command between two `╌` rules, then the
 * reason ("Dangerous rm operation on critical path: /tmp_bc") and the auto-deny countdown.
 * MEASURED live (`tui-fixtures/permission-dangerous-rm-2.1.289.txt`). The older reader cut the
 * body at the first `╌` (a file excerpt starts there), so the description became the "command"
 * and the command, the reason and the countdown were gone. `null` = not this shape: no rule, or
 * the rule opens a numbered file excerpt.
 */
function parseRuledPermission(
  body: string[],
): Pick<PermissionContext, "command" | "description" | "reason" | "autoDeny" | "about"> | null {
  const r1 = body.findIndex((l) => DASH_RULE_RE.test(l));
  if (r1 < 0) return null;
  const r2 = body.findIndex((l, k) => k > r1 && DASH_RULE_RE.test(l));
  if (r2 < 0) return null;
  const cmdRows = withoutGutter(body.slice(r1 + 1, r2));
  const firstCmd = cmdRows.find((l) => l.trim());
  if (!firstCmd || /^\s*\d+\s/.test(stripQuoteBar(firstCmd))) return null;
  const ind = Math.min(...cmdRows.filter((l) => l.trim()).map(indentOf));
  const command = cmdRows.map((l) => l.slice(ind).trimEnd()).join("\n").trim() || null;
  const description =
    body
      .slice(0, r1)
      .filter((l) => !PERMISSION_TIP_RE.test(l))
      .map((l) => stripQuoteBar(l).trim()) // a web search's words stand behind Claude Code's `│` rail
      .filter(Boolean)
      .join(" ") || null;
  const { about, rest } = aboutBlock(body.slice(r2 + 1));
  return { command, description, ...(about ? { about } : {}), ...reasonAndCountdown(rest) };
}

/** B573 (i) (audit QA C43, 2.1.329): an MCP tool's prompt now puts its call between `╌` rules and the
 *  server's "About the <name> Tool:" block under the closing one - where the reason sits. Read as
 *  the reason, it reached the card in the red-railed box with Claude Code's `│` rail in the text. It
 *  is B375's neutral block: the rows from the "About" title to the next blank row, rail stripped. */
function aboutBlock(all: string[]): { about: string | null; rest: string[] } {
  const rows = withoutExpandHint(all);
  const start = rows.findIndex((l) => l.trim());
  if (start < 0 || !opensAbout(rows, start)) return { about: null, rest: rows };
  let end = start + 1;
  while (end < rows.length && rows[end]!.trim()) end++;
  return { about: aboutText(rows.slice(start, end)), rest: rows.slice(end) };
}

/** B573 review: the MCP "About" title as Claude Code draws it - ending in `Tool:`, or cut at the
 *  pane's edge with `…` (`About the claude_ai_Google_Drive — search_fi…`). */
const ABOUT_TITLE_RE = /^\s*About the\s.*(?:\bTool:|…)\s*$/;

/** B573 review: Claude Code's hint under a long tool description; chrome, never the description. */
const EXPAND_HINT_RE = /^\s*\((?:ctrl|cmd)\+\w+ to (?:expand|collapse) description\)\s*$/i;

function withoutExpandHint(rows: string[]): string[] {
  return rows.filter((l) => !EXPAND_HINT_RE.test(stripQuoteBar(l)));
}

/** Does row `i` open the MCP "About the <name> Tool:" block? Its title shape, or an "About the"
 *  row whose next filled row carries Claude Code's rail. "About to delete …" is never one. */
function opensAbout(rows: string[], i: number): boolean {
  const row = rows[i] ?? "";
  if (!/^\s*About the\s/.test(row)) return false;
  if (ABOUT_TITLE_RE.test(row)) return true;
  const next = rows.slice(i + 1).find((l) => l.trim());
  return next !== undefined && QUOTE_BAR_RE.test(next);
}

function aboutText(rows: string[]): string {
  return rows
    .map((l) => stripQuoteBar(l).trim())
    .filter(Boolean)
    .join(" ");
}

/** B55: the reason and the auto-deny countdown, the rows after the command's closing `╌` rule. */
function reasonAndCountdown(rows: string[]): { reason: string | null; autoDeny: string | null } {
  const reasonRows: string[] = [];
  const denyRows: string[] = [];
  for (const l of rows) {
    if (!l.trim()) {
      if (reasonRows.length || denyRows.length) break;
      continue;
    }
    const deny = AUTO_DENY_RE.exec(l);
    if (deny) denyRows.push(deny[1]!.trim());
    else if (denyRows.length) denyRows.push(l.trim()); // the countdown's wrapped second row
    else reasonRows.push(l.trim());
  }
  return { reason: reasonRows.join(" ") || null, autoDeny: denyRows.join(" ") || null };
}

/**
 * B366 (MEASURED live on 2.1.310, `tui-fixtures/permission-dangerous-rm-long-2.1.310.txt`): the
 * command between the `╌` rules now carries a `│ ` gutter on every row, and the card printed it as
 * part of the command ("| UV_LINK_MODE=..."). Stripped only when every row has it, so a command
 * line that itself starts with a pipe stays.
 */
function withoutGutter(rows: string[]): string[] {
  const filled = rows.filter((l) => l.trim());
  if (!filled.length || !filled.every((l) => /^\s*\u2502 ?/.test(l))) return rows;
  return rows.map((l) => l.replace(/^(\s*)\u2502 ?/, "$1"));
}

/**
 * B366 (MEASURED live on 2.1.310, `tui-fixtures/permission-dangerous-rm-tall-2.1.310.txt`): a
 * command taller than the terminal pushes the prompt's title, description and opening rule off the
 * top; the reader found no title and dropped everything, though the command's last rows, the reason
 * and the countdown were still on screen. What is left is kept: the command marked as cut at the
 * top, the reason and the countdown. `null` = no closing rule with a reason or countdown under it.
 */
function parseCutPermission(lines: string[], q: number): Pick<PermissionContext, "command" | "reason" | "autoDeny"> | null {
  let r2 = -1;
  for (let i = q - 1; i >= 0 && i >= q - 80; i--) {
    if (DASH_RULE_RE.test(lines[i] ?? "")) {
      r2 = i;
      break;
    }
  }
  if (r2 < 0) return null;
  // the question row itself is never the reason (review 2026-10-27: a tall Write prompt read its
  // question as the reason and its whole excerpt as a command)
  const tail = reasonAndCountdown(lines.slice(r2 + 1, q).map((l) => (l ?? "").trimEnd()));
  if (!tail.reason && !tail.autoDeny) return null;
  let r1 = -1;
  for (let i = r2 - 1; i >= 0; i--) {
    if (DASH_RULE_RE.test(lines[i] ?? "")) {
      r1 = i;
      break;
    }
  }
  const cmdRows = withoutGutter(lines.slice(r1 + 1, r2).map((l) => (l ?? "").trimEnd()));
  const filled = cmdRows.filter((l) => l.trim());
  const ind = filled.length ? Math.min(...filled.map(indentOf)) : 0;
  const shown = cmdRows.map((l) => l.slice(ind)).join("\n").trim();
  return { command: shown ? (r1 < 0 ? `…\n${shown}` : shown) : null, ...tail };
}

/** T1853 - the block between the rule Claude Code draws above a permission prompt and its
 *  question: title row, then the command rows, the description, and (after a blank line) the
 *  reason. Measured shapes: `tui-fixtures/permission-prompt.txt` (CC 2.1.263 - the command rows
 *  carry a quote bar, no reason) and `permission-dangerous-rm.txt` (s850 - the command rows are
 *  indented deeper than the description, the reason sits alone between blank lines). */
export function parsePermissionContext(
  lines: string[],
  optionOneIdx: number,
  mutedRows?: boolean[],
): PermissionContext {
  const none: PermissionContext = { tool: null, agent: null, command: null, description: null, reason: null };
  let q = optionOneIdx - 1;
  while (q >= 0 && (!(lines[q] ?? "").trim() || DIVIDER_RE.test(lines[q] ?? ""))) q--;
  if (q < 0) return none;
  // the rule above the prompt, or failing that a row that reads as its title
  let top = -1;
  for (let i = q - 1; i >= 0 && i >= q - 80; i--) {
    const raw = lines[i] ?? "";
    if (DIVIDER_RE.test(raw) && raw.trim().length > 8) {
      top = i + 1;
      break;
    }
  }
  if (top < 0) {
    for (let i = q - 1; i >= 0 && i >= q - 80; i--) {
      if (PERMISSION_TITLE_RE.test(withoutTrailingHint(lines[i] ?? ""))) {
        top = i;
        break;
      }
    }
  }
  if (top < 0) {
    const cut = parseCutPermission(lines, q);
    return cut ? { ...none, ...cut } : none;
  }
  const rows = lines.slice(top, q).map((l) => (l ?? "").trimEnd());
  const titleAt = rows.findIndex((l) => l.trim());
  if (titleAt < 0) return none;
  let { title, stack } = splitPermissionStack(rows[titleAt]!.trim());
  let titleRows = 1;
  // B585 reviews (B): a title naming its asker wraps on a narrow screen, at any gap ("Bash command ·
  // from the general-" / "purpose agent", "Bash command ·" / "from the general-purpose agent",
  // "Bash command" / "· from the general-purpose agent"); up to two following rows complete it when
  // together they read "… · from the <name> agent". Otherwise the asker stays unparsed (and the
  // witness refuses any title or first description row with "from the … agent" in it).
  if (!PERMISSION_AGENT_RE.test(title)) {
    let acc = title;
    for (let k = 1; k <= 2; k++) {
      const next = (rows[titleAt + k] ?? "").trim();
      if (!next) break;
      acc = acc.endsWith("-") ? `${acc}${next}` : `${acc} ${next}`;
      const joined = splitPermissionStack(acc);
      const continues = /·/.test(acc.slice(title.length)) || /·\s*$/.test(title) || /·\s*from\b/i.test(title);
      if (continues && PERMISSION_AGENT_RE.test(joined.title)) {
        title = joined.title;
        stack = joined.stack ?? stack;
        titleRows = 1 + k;
        break;
      }
    }
  }
  const am = title.match(PERMISSION_AGENT_RE);
  const tool = (am ? am[1]! : title).trim() || null;
  const agent = am ? am[2]!.trim() : null;
  const asker = stack ? { tool, agent, stack } : { tool, agent };

  const bodyStart = top + titleAt + titleRows;
  let body = rows.slice(titleAt + titleRows);
  const ruled = parseRuledPermission(body);
  if (ruled) return { ...asker, ...ruled };
  // Body rows, cut where a file excerpt starts (it is drawn by the preamble path already).
  const excerpt = body.findIndex((l) => /^\s*\d+\s/.test(stripQuoteBar(l)) || /^\s*[╌┄]{3,}/.test(l));
  if (excerpt >= 0) body = body.slice(0, excerpt);
  const blocks: string[][] = [];
  const blockStarts: number[] = [];
  let cur: string[] = [];
  body.forEach((l, k) => {
    // B375: the MCP "About the <name> Tool:" row opens a block of its own, blank line or not.
    if (cur.length && opensAbout(body, k)) {
      blocks.push(cur);
      cur = [];
    }
    if (!l.trim()) {
      if (cur.length) blocks.push(cur);
      cur = [];
    } else {
      if (!cur.length) blockStarts.push(bodyStart + k);
      cur.push(l);
    }
  });
  if (cur.length) blocks.push(cur);
  if (!blocks.length) return { ...none, ...asker };

  const first = blocks[0]!;
  // B16 (CC 2.1.284): no quote bar any more - the command is drawn in the default colour and the
  // description under it in grey, at the same indent. With the row colours at hand, they decide.
  if (mutedRows && !QUOTE_BAR_RE.test(first[0]!)) {
    const muted = first.map((_, k) => mutedRows[blockStarts[0]! + k] === true);
    const split = muted.indexOf(true);
    if (split > 0 && muted.slice(split).every(Boolean)) {
      const cmd = first.slice(0, split);
      const ind = Math.min(...cmd.map(indentOf));
      return {
        ...asker,
        command: cmd.map((l) => l.slice(ind)).join("\n"),
        description: first.slice(split).map((l) => l.trim()).join(" "),
        ...reasonAndAbout(blocks.slice(1)),
      };
    }
  }
  const barred = QUOTE_BAR_RE.test(first[0]!);
  const i0 = indentOf(barred ? stripQuoteBar(first[0]!) : first[0]!);
  let n = 0;
  while (
    n < first.length &&
    (barred ? QUOTE_BAR_RE.test(first[n]!) : indentOf(first[n]!) >= i0)
  ) {
    n++;
  }
  const cmdRows = first.slice(0, n).map((l) => (barred ? stripQuoteBar(l) : l));
  const minIndent = Math.min(...cmdRows.map(indentOf));
  const command = cmdRows.map((l) => l.slice(minIndent)).join("\n") || null;
  const description = first.slice(n).map((l) => l.trim()).join(" ") || null;
  return { ...asker, command, description, ...reasonAndAbout(blocks.slice(1)) };
}

/** B375: an MCP tool's prompt carries the server's description of the tool ("About the <server> -
 *  <tool>: ..."). Claude Code draws it as a plain grey quote; it is no reason to worry, so it leaves
 *  the reason (the red-railed line) for a neutral block of its own. */
function reasonAndAbout(blocks: string[][]): { reason: string | null; about: string | null } {
  // 2.1.310 draws an italic "About the <name> Tool:" row over the description in a dim-railed box.
  // B573 review: a title cut at the pane edge ends in "…"; Claude Code's expand hint is chrome.
  const kept = blocks.map(withoutExpandHint).filter((b) => b.length);
  const about = kept.map((b) => opensAbout(b, 0) || /^About the\s.*\bTool:/.test(b.map((l) => l.trim()).join(" ")));
  const text = kept.map((b, i) => (about[i] ? aboutText(b) : b.map((l) => l.trim()).join(" ")));
  return {
    reason: text.filter((_, i) => !about[i]).join("\n") || null,
    about: text.filter((_, i) => about[i]).join("\n") || null,
  };
}

/** B606: a "don't ask again ... in <path>" option wrapped mid-path at the pane's width ("…/claude-"
 *  then "projects/alpha" on the next row, at column 0) was read as a label and a description; a
 *  label cut right after a path separator or a hyphen takes its next row back. */
export function joinWrappedPathOption<O extends { label: string; desc?: string }>(o: O): O {
  if (!o.desc || /\s/.test(o.desc) || !/[-/\\]$/.test(o.label)) return o;
  const { desc, ...rest } = o;
  return { ...rest, label: o.label + desc } as O;
}

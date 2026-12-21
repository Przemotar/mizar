// B726 (report 2026-11-30-2255: "/chrome is not handled ... every command must be handled"; the owner's
// rule D0075) - a Claude Code dialog with UNNUMBERED choices, read off the screen and mirrored as a card,
// the T1778 way (`pty-plugin-tui.ts`, `pty-feedback-tui.ts`): a CC-owned screen gets a card, never only
// "open the raw terminal". One reader for every such dialog, not one per command.
//
// THE SCREEN, MEASURED (his report's raw terminal, Claude Code 2.1.332, 78x26):
//
//   Claude in Chrome                                              <- the title
//   Let Claude use your Chrome browser: open sites, fill forms, take
//   screenshots, and read console logs and network requests.
//   Status:     ○not enabled in this session                     <- body rows, as drawn
//   Extension:  ✓ installed
//   By default: ○off
//   > Manage permissions                                          <- the caret row
//     Reconnect extension                                         <- its siblings, at the label's column
//     Turn on by default
//   For one session, start with claude --chrome or claude --no-chrome. ...
//   Learn more: https://code.claude.com/docs/en/chrome
//   ↑/↓ to navigate · Enter to select · Esc to close              <- the footer (required)
//
// The footer is the required marker (the AUQ rule): words alone are prose until Claude Code says the
// screen takes keys. A numbered menu (`❯ 1. Yes`) is a question and belongs to the AUQ reader, never
// here. With a prompt box on screen only the rows below it are read (B150): a reply quoting these
// words is not the dialog. Nothing here writes; the card asks, the caller writes the keys.

import { hintFor, isHintRow, keyHints, movesInList, offers } from "@/lib/cc-key-hints";
import { optionRow, parseMcpServerDialog, parseTrustDialog, stripQuoteBar } from "@/lib/pty-auq";
import type { AuqKeyStep } from "@/lib/pty-auq";
import { rowsBelowComposer } from "@/lib/pty-activity";
import { parseRewindList } from "@/lib/rewind";
import { parseLoginScreen } from "@/lib/cc-login";

export interface DialogTuiOption {
  /** 0-based position among the choice rows, in screen order */
  pos: number;
  label: string;
  /** the row Claude Code's caret is on */
  selected: boolean;
  /** B797: the value in force (a tabbed panel's ✔ row, /sandbox's mode) */
  current?: boolean;
  /** B737: a Space-toggle row's box ([✔] / [ ]) */
  checked?: boolean;
  /** B737: a Space-toggle row's value as drawn ("on", "off", "Mixed") */
  value?: string;
  /** B737: the rows Claude Code draws under it (an MCP server's command) */
  detail?: string;
}

export interface DialogTuiScreen {
  title: string;
  /** the rows between the title and the choices, and after the choices, as drawn */
  body: string[];
  after: string[];
  options: DialogTuiOption[];
  /** Claude Code's own key line, shown in the card as it is */
  footer: string;
  /** B728: a panel with no choices whose footer offers Enter ("Enter to copy link"): the button's
   *  label ("Copy link"), which presses Enter. */
  enterLabel?: string;
  /** B729: a text field (/add-dir's "Directory path" box): its label and the hint Claude Code draws in it. */
  input?: { label: string; placeholder: string };
  /** B730: the choices are stops on a slider moved with ←/→ (/autocompact), not rows moved with ↑/↓. */
  axis?: "horizontal";
  /** B737: a multi-select panel ("Space to toggle"): a row with a box or a value toggles with Space, a
   *  bare row ("Continue") takes Enter. */
  toggle?: boolean;
  /** B738: /artifacts' browser - each row has Attach (Enter) and Copy URL (c); deleting and renaming
   *  stay in Claude Code's own screen (they change the account). */
  artifacts?: boolean;
  /** B797: a panel with tabs (`←/→ to switch`, /sandbox): their titles and which one is drawn (null
   *  when the screen does not say) */
  tabs?: { titles: string[]; current: number | null };
  /** B797: the tab row has the keys (`↓ to navigate`): a choice takes a ↓ into the list first */
  tabFocus?: boolean;
}

const isListFooter = (l: string) => movesInList(l) && hintFor(l, "enter") !== null && hintFor(l, "esc") !== null;
/** B728 (2.1.332): "Enter to copy link · Esc to close", "Enter to confirm · Esc to cancel" - no arrows. */
const enterOnly = (l: string): string | null => (isHintRow(l, 2) && /^\w+$/.test(hintFor(l, "esc") ?? "") ? hintFor(l, "enter") : null);
const CARET_RE = /^(\s*)[>❯]\s+(\S.*)$/;
/** B851: a text field's row from 2.1.353 on: `  > ` and its example or what was typed. */
const FIELD_RE = /^\s*>(?:\s|$)/;
// B797 (qa-run C57, 2.1.334): in a Mizar pane Claude Code draws the rule above a panel as `▔` (the
// probe's classic renderer drew `─`): /access, and the tabbed /sandbox, measured.
const RULE_RE = /^[\s─━▔—_=–-]+$/;
/** How far above its footer a dialog may start. */
const MAX_ROWS = 40;

/** The dialog on screen, or null when there is none (or it is a numbered menu: the AUQ reader's). */
/** B851: /changelog's `──── You updated from 2.1.346 ────` between two versions: no stop for the caret. */
const GROUP_RULE_RE = /^\s*─{2,} .+ ─{2,}\s*$/;
/** B813: a row's leading status mark in a list like /mcp's servers. */
const STATUS_MARK_RE = /^[✔✓⚠…✘✗◯○]\s/;

export function parseDialogTui(screen: string[], above?: () => string[]): DialogTuiScreen | null {
  const lines = rowsBelowComposer(screen).map((l) => stripQuoteBar(l ?? "").replace(/\s+$/, ""));

  // B698: /login's screens are the login card's (its browser step ends with "Esc to cancel" under a
  // rule, which read as a B727 info panel and put the card away)
  if (parseLoginScreen(lines)) return null;
  // B752: the folder-trust and new-MCP-server screens are their own cards' (read in the menu chain,
  // after this reader: a generic dialog here hid them)
  if (parseTrustDialog(screen) || parseMcpServerDialog(screen)) return null;
  // B737: a Space-toggle panel first - its footer has arrows and Enter too; B738 the artifact browser
  const toggled = togglePanel(lines) ?? artifactsPanel(lines);
  if (toggled) return toggled;
  // B797: a panel with tabs - its list footer has arrows and Enter too (after B737 / B738's own shapes,
  // which carry tab rows of their own)
  const tabbed = tabbedPanel(lines, above);
  if (tabbed) return tabbed;
  let foot = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (isListFooter(lines[i]!)) {
      foot = i;
      break;
    }
  }
  if (foot < 0) {
    const slider = sliderPanel(lines);
    if (slider) return slider;
    // B728: an Enter-and-Esc footer counts only as the last row on screen (as the info panel's)
    const last = lastContentRow(lines);
    if (last >= 0 && enterOnly(lines[last]!) !== null) foot = last;
    else return infoPanel(lines);
  }
  let top = Math.max(0, foot - MAX_ROWS);
  for (let i = foot - 1; i >= top; i--) {
    if (RULE_RE.test(lines[i]!) && lines[i]!.trim().length >= 8) {
      top = i + 1;
      break;
    }
  }
  const block = lines.slice(top, foot);
  if (block.some((l) => optionRow(l) !== null)) return null;
  const caretAt = block.findIndex((l) => CARET_RE.test(l));
  const enterVerb = enterOnly(lines[foot]!);
  // B729: a text field (/add-dir's path box) - the card's own field types into it
  if (enterVerb && block.some((l) => /^\s*[╭│╰]/.test(l))) return textPanel(block, lines[foot]!.trim(), enterVerb);
  // B851: the same field without its frame (2.1.353: "  > ../other-project" under its label)
  if (enterVerb && block.filter((l) => FIELD_RE.test(l)).length === 1 && !block.some((l) => /^\s*❯/.test(l))) {
    return textPanel(block, lines[foot]!.trim(), enterVerb);
  }
  if (caretAt < 0) return enterVerb ? enterPanel(block, lines[foot]!.trim(), enterVerb) : null;
  const m = CARET_RE.exec(block[caretAt]!)!;
  // B732: /theme marks the current row "❯ ✔ Dark mode" - its siblings' labels sit under the text after
  // the mark, two columns right of the caret row's label
  const rawCol = block[caretAt]!.indexOf(m[2]!);
  const labelCol = rawCol + (/^✔\s/.test(m[2]!) ? 2 : 0);
  // B813 (report 2026-12-03-0024): /mcp's server list starts every row with its status (✔ connected,
  // ⚠ needs sign-in, … pending), so its siblings sit in the caret row's own label column; its group
  // headings ("Other MCPs") have no status and are no choices
  const statusList = STATUS_MARK_RE.test(m[2]!);
  const isSibling = (l: string) => {
    const lead = l.length - l.trimStart().length;
    if (l.trim() === "" || CARET_RE.test(l)) return false;
    return lead === labelCol || (statusList && lead === rawCol && STATUS_MARK_RE.test(l.trim()));
  };
  let first = caretAt;
  while (first > 0 && isSibling(block[first - 1]!)) first--;
  let last = caretAt;
  while (last + 1 < block.length && isSibling(block[last + 1]!)) last++;
  const choices = block.slice(first, last + 1).filter((l) => !GROUP_RULE_RE.test(l));
  const options: DialogTuiOption[] = choices.map((l, pos) => {
    const caret = CARET_RE.exec(l);
    return { pos, label: (caret ? caret[2]! : l).trim(), selected: caret !== null };
  });
  const before = block.slice(0, first).filter((l) => l.trim() !== "");
  if (!before.length) return null;
  // B734: typed /rewind's checkpoint list - one choice per message of his (its text and the line under
  // it), read by B633's own list reader; while Mizar drives the list itself no card shows (visibleDialog)
  if (before[0]!.trim() === "Rewind") return rewindList(block, before, lines[foot]!.trim());
  return {
    title: before[0]!.trim(),
    body: before.slice(1).map((l) => l.trim()),
    after: block.slice(last + 1).filter((l) => l.trim() !== "").map((l) => l.trim()),
    options,
    footer: lines[foot]!.trim(),
  };
}

/** The last row with content: blank rows and the rule Claude Code draws under a panel (2.1.332 puts
 *  the session's name in it, `──── my-session ─`) are skipped. */
function lastContentRow(lines: string[]): number {
  let i = lines.length - 1;
  while (i >= 0 && (lines[i]!.trim() === "" || /^\s*[─━]{8,}/.test(lines[i]!))) i--;
  return i;
}

/** B729 (2.1.332): /add-dir - a title, a line about it, the field's label, the box with a hint; from
 *  2.1.353 the field is one `> hint` row with no box (B851). */
function textPanel(block: string[], footer: string, verb: string): DialogTuiScreen | null {
  const rows = block.filter((l) => l.trim() !== "");
  const lineAt = rows.findIndex((l) => FIELD_RE.test(l));
  const boxAt = rows.findIndex((l) => /^\s*╭/.test(l));
  if (boxAt < 0 && lineAt >= 2) {
    return {
      title: rows[0]!.trim(),
      body: rows.slice(1, lineAt - 1).map((l) => l.trim()),
      after: rows.slice(lineAt + 1).map((l) => l.trim()),
      options: [],
      footer,
      enterLabel: verb.trim().replace(/^./, (c) => c.toUpperCase()),
      input: { label: rows[lineAt - 1]!.trim(), placeholder: rows[lineAt]!.replace(FIELD_RE, "").trim() },
    };
  }
  if (boxAt < 2) return null;
  // the row under the box's top (its left bar may already be gone: stripQuoteBar takes a leading "│")
  const inside = rows[boxAt + 1] && !/^\s*╰/.test(rows[boxAt + 1]!) ? rows[boxAt + 1]! : "";
  const placeholder = inside.replace(/^\s*│/, "").replace(/│\s*$/, "").trim();
  // B798: the rows under the box (/plugin's Add marketplace lists the source shapes it takes)
  const bottom = rows.findIndex((l, i) => i > boxAt && /^\s*╰/.test(l));
  return {
    title: rows[0]!.trim(),
    body: rows.slice(1, boxAt - 1).map((l) => l.trim()),
    after: bottom > 0 ? rows.slice(bottom + 1).map((l) => l.trim()) : [],
    options: [],
    footer,
    enterLabel: verb.trim().replace(/^./, (c) => c.toUpperCase()),
    input: { label: rows[boxAt - 1]!.trim(), placeholder },
  };
}

/** B730 (2.1.332): /autocompact's slider - "Window: auto", a track with ▲ under the current stop, the
 *  stops ("auto  100k  200k ... 1m"), "←/→ to adjust · Enter to apply · Esc to cancel" as the last row. */
const isSliderFooter = (l: string) => isHintRow(l) && offers(l, { "←/→": "adjust" }) && hintFor(l, "enter") !== null && hintFor(l, "esc") !== null;

function sliderPanel(lines: string[]): DialogTuiScreen | null {
  const foot = lastContentRow(lines);
  if (foot < 0 || !isSliderFooter(lines[foot]!)) return null;
  let top = 0;
  for (let i = foot - 1; i >= Math.max(0, foot - MAX_ROWS); i--) {
    if (RULE_RE.test(lines[i]!) && lines[i]!.trim().length >= 8) {
      top = i + 1;
      break;
    }
  }
  const rows = lines.slice(top, foot).filter((l) => l.trim() !== "");
  const track = rows.findIndex((l) => /^\s*[─━]*▲[─━]*\s*$/.test(l));
  if (track < 1 || track + 1 >= rows.length) return null;
  const stops = rows[track + 1]!.trim().split(/\s+/);
  const valueRow = rows.slice(0, track).reverse().find((l) => /^\s*\w[\w ]*:\s*\S/.test(l));
  const value = valueRow?.split(":").pop()?.trim() ?? "";
  // the caret's column decides when the value row names no stop
  const caretCol = rows[track]!.indexOf("▲");
  const stopCols = stops.map((s) => rows[track + 1]!.indexOf(s));
  const byCol = stopCols.reduce((best, c, i) => (Math.abs(c - caretCol) < Math.abs(stopCols[best]! - caretCol) ? i : best), 0);
  const current = stops.includes(value) ? stops.indexOf(value) : byCol;
  return {
    title: rows[0]!.trim(),
    body: rows.slice(1, track).map((l) => l.trim()),
    after: [],
    options: stops.map((s, pos) => ({ pos, label: s, selected: pos === current })),
    footer: lines[foot]!.trim(),
    axis: "horizontal",
  };
}

/** B737 (2.1.332): "↑/↓ to navigate · Space to toggle · [Enter to confirm · ]Esc to cancel" as the last
 *  row - /import's "[✔] <item>" rows (a detail row under some), /auto-mode-setup's "<label>  <value>" rows
 *  and its "Continue". */
const isToggleFooter = (l: string) => offers(l, { space: "toggle" }) && hintFor(l, "esc") !== null;

function togglePanel(lines: string[]): DialogTuiScreen | null {
  const foot = lastContentRow(lines);
  if (foot < 0 || !isToggleFooter(lines[foot]!)) return null;
  let top = 0;
  for (let i = foot - 1; i >= Math.max(0, foot - MAX_ROWS); i--) {
    if (RULE_RE.test(lines[i]!) && lines[i]!.trim().length >= 8) {
      top = i + 1;
      break;
    }
  }
  const rows = lines.slice(top, foot).filter((l) => l.trim() !== "");
  if (rows.some((l) => optionRow(l) !== null)) return null; // a multi-select question (2.1.339+), the AUQ reader's
  const caretAt = rows.findIndex((l) => CARET_RE.test(l));
  if (caretAt < 1) return null;
  const m = CARET_RE.exec(rows[caretAt]!)!;
  const col = rows[caretAt]!.indexOf(m[2]!);
  const lead = (l: string) => l.length - l.trimStart().length;
  let first = caretAt;
  while (first > 1 && lead(rows[first - 1]!) >= col) first--;
  const options: DialogTuiOption[] = [];
  const after: string[] = [];
  for (const raw of rows.slice(first)) {
    const caret = CARET_RE.exec(raw);
    const text = (caret ? caret[2]! : raw).trim();
    const at = caret ? col : lead(raw);
    if (at > col && options.length) {
      const o = options[options.length - 1]!;
      o.detail = o.detail ? `${o.detail}\n${text}` : text;
      continue;
    }
    if (at < col) {
      after.push(text);
      continue;
    }
    const box = /^\[(✔|✓|x|X| )\]\s+(.*)$/.exec(text);
    const pair = /^(.*?\S)\s{2,}(\S.*)$/.exec(text);
    options.push({
      pos: options.length,
      label: box ? box[2]! : pair ? pair[1]! : text,
      selected: caret !== null,
      ...(box ? { checked: box[1] !== " " } : pair ? { value: pair[2]! } : {}),
    });
  }
  if (!options.length) return null;
  const enter = hintFor(lines[foot]!, "enter");
  return {
    title: rows[0]!.trim(),
    body: rows.slice(1, first).map((l) => l.trim()),
    after,
    options,
    footer: lines[foot]!.trim(),
    toggle: true,
    ...(enter ? { enterLabel: enter.replace(/^./, (c) => c.toUpperCase()) } : {}),
  };
}

/** B738 (2.1.332): /artifacts - "Artifacts  All  Mine  Shared  Pinned", a search box, one row per
 *  artifact ("⧉ <title>   <meta>", "↳" for a public copy), "↓ 380 more", and a key line that wraps:
 *  "c to copy url · d to delete · ... · Enter to attach · ... · Esc to close". */
function artifactsPanel(lines: string[]): DialogTuiScreen | null {
  const last = lastContentRow(lines);
  if (last < 1) return null;
  const keyLine = `${lines[last - 1]!.trim()} ${lines[last]!.trim()}`;
  const footAt = hintFor(lines[last]!, "c") === "copy url" ? last : hintFor(lines[last - 1]!, "c") === "copy url" ? last - 1 : -1;
  if (footAt < 0 || !offers(keyLine, { enter: "attach" })) return null;
  let top = 0;
  for (let i = footAt - 1; i >= Math.max(0, footAt - MAX_ROWS); i--) {
    if (RULE_RE.test(lines[i]!) && lines[i]!.trim().length >= 8) {
      top = i + 1;
      break;
    }
  }
  const rows = lines.slice(top, footAt).filter((l) => l.trim() !== "");
  const options: DialogTuiOption[] = [];
  const after: string[] = [];
  for (const raw of rows) {
    const caret = CARET_RE.exec(raw);
    const text = (caret ? caret[2]! : raw).trim();
    const item = /^([⧉↳])\s+(.*?\S)(?:\s{2,}(\S.*))?$/.exec(text);
    if (item) options.push({ pos: options.length, label: item[2]!, selected: caret !== null, ...(item[3] ? { value: item[3] } : {}) });
    else if (/^↓\s+\d+\s+more/.test(text)) after.push(text);
  }
  if (!options.length) return null;
  return {
    title: "Artifacts",
    body: [],
    after,
    options,
    footer: (footAt === last ? lines[last]! : keyLine).trim(),
    artifacts: true,
  };
}

/** B738: an artifact's Copy URL - the caret moved, then Claude Code's own `c`. */
export function dialogKeyAtPlan(delta: number, key: string): AuqKeyStep[] {
  const steps: AuqKeyStep[] = [];
  if (delta !== 0) steps.push({ keys: (delta > 0 ? "\x1b[B" : "\x1b[A").repeat(Math.abs(delta)), delayMs: 0 });
  steps.push({ keys: key, delayMs: steps.length ? 150 : 0 });
  return steps;
}

/** B737: move Claude Code's caret by `delta` rows and press Space (a toggle row). */
export function dialogTogglePlan(delta: number): AuqKeyStep[] {
  const steps: AuqKeyStep[] = [];
  if (delta !== 0) steps.push({ keys: (delta > 0 ? "\x1b[B" : "\x1b[A").repeat(Math.abs(delta)), delayMs: 0 });
  steps.push({ keys: " ", delayMs: steps.length ? 150 : 0 });
  return steps;
}

/** B729: type `text` into Claude Code's field, then its Enter. */
export function dialogTypePlan(text: string): AuqKeyStep[] {
  return [
    { keys: text, delayMs: 0 },
    { keys: "\r", delayMs: 150 },
  ];
}

function rewindList(block: string[], before: string[], footer: string): DialogTuiScreen | null {
  const entries = parseRewindList([...block, footer]);
  if (!entries) return null;
  return {
    title: "Rewind",
    body: before.slice(1).map((l) => l.trim()),
    after: [],
    options: entries.map((e, pos) => ({ pos, label: e.detail ? `${e.text} · ${e.detail}` : e.text, selected: e.selected })),
    footer,
  };
}

/** B734: no Claude Code dialog card while Mizar drives the session itself (Rewind to here, a
 *  subagent's direct line): its own keys move that screen, and a card on it would race them. */
export function visibleDialog(screen: DialogTuiScreen | null, mizarDriving: boolean): DialogTuiScreen | null {
  return mizarDriving ? null : screen;
}

/** B728: a panel with no choices and an Enter action (/passes, /usage-credits): one button. */
function enterPanel(block: string[], footer: string, verb: string): DialogTuiScreen | null {
  const rows = block.filter((l) => l.trim() !== "");
  if (!rows.length) return null;
  const indent = Math.min(...rows.map((l) => l.length - l.trimStart().length));
  const label = verb.trim().replace(/^./, (c) => c.toUpperCase());
  return { title: rows[0]!.trim(), body: rows.slice(1).map((l) => l.slice(indent).trimEnd()), after: [], options: [], footer, enterLabel: label };
}

// B727 (measured on 2.1.332): an info panel - /goal, /tasks, /workflows, /mobile's QR code, /ide -
// ends with a bare "Esc to close" as the LAST row on screen; it has no choices (a caret row in it,
// /tasks's "❯ Earlier in this session (0)", is shown as drawn). Its block starts below the rule above it.
// B813: /mcp's sign-in wait ("Authenticate with <server> · Waiting for you to sign in…") ends with "Esc to go back".
// B851 (2.1.352): a version's notes in /changelog (`↑/↓ to navigate · esc to go back`) and /notifications
// (`s to open settings · esc to close`) are text too: nothing on them is chosen with Enter.
const isInfoFooter = (l: string) => isHintRow(l) && offers(l, { esc: ["close", "cancel", "go back"] }) && keyHints(l).every((h) => h.key === "esc" || h.does === "navigate" || h.does === "open settings");

function infoPanel(lines: string[]): DialogTuiScreen | null {
  const foot = lastContentRow(lines);
  if (foot < 0 || !isInfoFooter(lines[foot]!)) return null;
  let top = -1;
  for (let i = foot - 1; i >= Math.max(0, foot - MAX_ROWS); i--) {
    if (RULE_RE.test(lines[i]!) && lines[i]!.trim().length >= 8) {
      top = i + 1;
      break;
    }
  }
  if (top < 0) return null;
  const rows = lines.slice(top, foot).filter((l) => l.trim() !== "");
  if (!rows.length || rows.some((l) => optionRow(l) !== null)) return null;
  const indent = Math.min(...rows.map((l) => l.length - l.trimStart().length));
  return { title: rows[0]!.trim(), body: rows.slice(1).map((l) => l.slice(indent).trimEnd()), after: [], options: [], footer: lines[foot]!.trim() };
}

/** Move Claude Code's caret by `delta` rows (B730: stops, with ←/→, on a slider) and press Enter. */
export function dialogSelectPlan(delta: number, axis?: "horizontal"): AuqKeyStep[] {
  const steps: AuqKeyStep[] = [];
  const [fwd, back] = axis === "horizontal" ? ["\x1b[C", "\x1b[D"] : ["\x1b[B", "\x1b[A"];
  if (delta !== 0) steps.push({ keys: (delta > 0 ? fwd : back).repeat(Math.abs(delta)), delayMs: 0 });
  steps.push({ keys: "\r", delayMs: steps.length ? 150 : 0 });
  return steps;
}

// B797 (MEASURED on 2.1.334, every tab and row of /sandbox walked; fixtures sandbox-*-2.1.334): a
// panel with tabs. Under a rule, the title and the tabs on one row (`Sandbox  Mode   Overrides
// Config`, the drawn tab told only by colour); the choices at fixed columns - caret at 2, the ✔ of the
// value in force at 4, the label at 6; explanations under them; the last row the footer:
//   `↓ to navigate · ←/→ to switch · Esc to close`   the tab row has the keys (as the panel opens,
//                                                     and after ←/→); the first ↓ only enters the list
//   `↑/↓ to navigate · ←/→ to switch · Enter to select · Esc to close`   the list has them
//   `←/→ to switch · Esc to close`                   a tab with nothing to choose
// Enter closes the panel and leaves one line (`✓ Sandbox enabled …`); Esc closes it with none. A tab
// taller than the screen (/sandbox's Config, ~140 rows) starts in the scrollback: `above` gives it.
const isTabbedFooter = (l: string) => offers(l, { "←/→": "switch", esc: "close" });
/** The rule above the tab row: `─` in the classic renderer, `▔` in a pane (qa-run C56, as /plugin and /usage). */
const TABBED_RULE_RE = /^[\s─━▔]+$/;
const TAB_ROW_RE = /^\s{0,4}(\S+(?: \S+)*)((?:\s{2,}\S+(?: \S+)*){2,})\s*$/;
const TABBED_OPTION_RE = /^ {2}([❯>]| ) ([✔✓]| ) (\S.*)$/;
/** Which of /sandbox's tabs a screen shows, by what only that tab draws. */
const SANDBOX_TABS: Record<string, RegExp> = {
  Mode: /\bNo sandbox$|^Sandbox commands, with /,
  Overrides: /unsandboxed fallback|^Strict sandbox mode|Turn the sandbox on in the Mode tab/,
  Config: /^Excluded commands:|^Reads denied:|^Writes (?:allowed|denied):/,
};

function tabbedPanel(viewport: string[], above?: () => string[]): DialogTuiScreen | null {
  const foot = lastContentRow(viewport);
  if (foot < 0) return null;
  if (!isTabbedFooter(viewport[foot]!)) return clippedTabbedPanel(viewport, foot);
  const findHeader = (rows: string[], end: number): number => {
    for (let i = end - 1; i >= 1; i--) {
      if (TABBED_RULE_RE.test(rows[i - 1]!) && rows[i - 1]!.trim().length >= 8 && TAB_ROW_RE.test(rows[i]!)) return i;
    }
    return -1;
  };
  let rows = viewport;
  let end = foot;
  let head = findHeader(rows, end);
  if (head < 0 && above) {
    const back = above().map((l) => stripQuoteBar(l ?? "").replace(/\s+$/, ""));
    rows = [...back, ...viewport];
    end = foot + back.length;
    head = findHeader(rows, end);
  }
  if (head < 0) return null;
  const tabRow = TAB_ROW_RE.exec(rows[head]!)!;
  const title = tabRow[1]!.trim();
  const titles = tabRow[2]!.trim().split(/\s{2,}/);
  const block = rows.slice(head + 1, end);
  const options: DialogTuiOption[] = [];
  let firstOpt = -1;
  let lastOpt = -1;
  block.forEach((l, i) => {
    const m = TABBED_OPTION_RE.exec(l);
    if (!m || (lastOpt >= 0 && i !== lastOpt + 1)) return;
    if (firstOpt < 0) firstOpt = i;
    lastOpt = i;
    options.push({ pos: options.length, label: m[3]!.trim(), selected: m[1] !== " ", current: m[2] !== " " });
  });
  const text = (from: number, to: number) => block.slice(from, to).filter((l) => l.trim() !== "");
  const indent = (ls: string[]) => (ls.length ? Math.min(...ls.map((l) => l.length - l.trimStart().length)) : 0);
  const before = options.length ? text(0, firstOpt) : text(0, block.length);
  const after = options.length ? text(lastOpt + 1, block.length) : [];
  const footer = rows[end]!.trim();
  const shown = [...options.map((o) => o.label), ...before.map((l) => l.trim())];
  const current = title === "Sandbox" ? titles.findIndex((t) => SANDBOX_TABS[t] && shown.some((s) => SANDBOX_TABS[t]!.test(s))) : -1;
  // with nothing to tell the tabs apart (/sandbox's Config and Overrides while it is off), "Sandbox is
  // not enabled" alone is Config's: Overrides says how to turn it on
  const fallback = title === "Sandbox" && current < 0 && shown.length === 1 && /^Sandbox is not enabled$/.test(shown[0]!) ? titles.indexOf("Config") : -1;
  const bi = indent(before);
  return {
    title,
    body: before.map((l) => l.slice(bi).trimEnd()),
    after: after.map((l) => l.trim()),
    options,
    footer,
    tabs: { titles, current: current >= 0 ? current : fallback >= 0 ? fallback : null },
    tabFocus: !offers(footer, { enter: "select" }),
  };
}

/** B797 (qa-run C56, 2.1.334): in a pane a tab taller than the screen (/sandbox's Config with the sandbox
 *  on) is drawn from its TOP and its footer falls below the screen: the rule, the tab row of one-word
 *  tabs, rows to the screen's last row, no prompt box. Read as the same panel, its footer unknown; the
 *  tab row has the keys (it does as a panel opens and after ←/→, the only ways to reach such a tab). */
function clippedTabbedPanel(lines: string[], last: number): DialogTuiScreen | null {
  if (last < lines.length - 2) return null; // it must run to the screen's end
  for (let i = 1; i < last; i++) {
    if (!(TABBED_RULE_RE.test(lines[i - 1]!) && lines[i - 1]!.trim().length >= 8)) continue;
    const row = TAB_ROW_RE.exec(lines[i]!);
    if (!row) continue;
    const titles = row[2]!.trim().split(/\s{2,}/);
    if (!/^[A-Z][a-z]+$/.test(row[1]!.trim()) || !titles.every((t) => /^[A-Z][a-z]{1,14}$/.test(t))) continue;
    const body = lines.slice(i + 1, last + 1).filter((l) => l.trim() !== "");
    // read only: no caret, no key line (a panel with choices or keys on screen is another reader's)
    if (!body.length || body.some((l) => /[❯>]\s/.test(l.trimStart().slice(0, 2)) || hintFor(l, "esc") !== null || hintFor(l, "enter") !== null)) return null;
    const title = row[1]!.trim();
    const shown = body.map((l) => l.trim());
    const current = title === "Sandbox" ? titles.findIndex((t) => SANDBOX_TABS[t] && shown.some((x) => SANDBOX_TABS[t]!.test(x))) : -1;
    const bi = Math.min(...body.map((l) => l.length - l.trimStart().length));
    return {
      title,
      body: [...body.map((l) => l.slice(bi).trimEnd()), "…"],
      after: [],
      options: [],
      footer: "",
      tabs: { titles, current: current >= 0 ? current : null },
      tabFocus: true,
    };
  }
  return null;
}

/** B797: switch a tabbed panel's tab by `delta` (←/→). */
export function dialogTabPlan(delta: number): AuqKeyStep[] {
  return delta === 0 ? [] : [{ keys: (delta > 0 ? "\x1b[C" : "\x1b[D").repeat(Math.abs(delta)), delayMs: 0 }];
}

/** B797: a tabbed panel's choice: ↓ into the list when the tab row has the keys (the caret then sits
 *  on the row it showed), the caret moved, Enter. Separate writes, a repaint between them (s825). */
export function dialogTabbedSelectPlan(delta: number, tabFocus: boolean): AuqKeyStep[] {
  const steps: AuqKeyStep[] = [];
  if (tabFocus) steps.push({ keys: "\x1b[B", delayMs: 0 });
  if (delta !== 0) steps.push({ keys: (delta > 0 ? "\x1b[B" : "\x1b[A").repeat(Math.abs(delta)), delayMs: steps.length ? 150 : 0 });
  steps.push({ keys: "\r", delayMs: steps.length ? 150 : 0 });
  return steps;
}

/** Claude Code's own Esc: the dialog closes. */
export const dialogClosePlan = (): AuqKeyStep[] => [{ keys: "\x1b", delayMs: 0 }];

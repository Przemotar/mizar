// T1778 (owner ruling: it must not open the terminal; it has to be implemented as a custom UI
// in the launcher) — Claude Code's `/plugin` TUI, read off the PTY
// screen and turned into a card the launcher can drive.
//
// THE CLASS. `/plugin` is a CC-OWNED INTERACTIVE SCREEN: the launcher sends the command, Claude
// Code paints its own full-screen menu in the terminal, and the pane — whose only content channel
// is the transcript — has nothing to show. That is the same class as AskUserQuestion under PTY
// (L15/F25), and it gets the same treatment: detect the screen, mirror it as a card, drive the
// real TUI by INDEX (caret-move + Enter, `pty-auq.ts`'s plan shape), never open a raw terminal.
//
// THE SCREEN, MEASURED — not from the screenshot, from a capture: audit instance, 2026-09-20,
// CC 2.1.278, raw PTY bytes replayed through the emulator the pane itself runs. The verbatim
// screen is `src/lib/tui-fixtures/plugin-tui.txt` (the drift gate ages it) and the raw capture is
// `src-tauri/tests/fixtures/pty-screens/plugin-tui-2.1.278.txt`:
//
//     Plugins  Discover   Installed   Marketplaces   Errors   Stats     <- the tab row
//     Discover plugins (1/312)                                          <- the heading
//     ╭───────────────╮ ⌕ Search… ╰───────────────╯                     <- chrome
//     ⚠ Warning: Failed to load marketplace 'x' …                       <- chrome
//     ❯ ◯ frontend-design · claude-plugins-official · 1.3M installs     <- a row; ❯ = the caret
//         Create distinctive, production-grade frontend interfaces wi…  <- its description
//     ↓ more below
//     Type to search · Space to toggle · Enter to view · Esc to go back <- the footer
//
// and, once a plugin is chosen, the same frame holds the INSTALL-SCOPE menu instead of the list
// (the owner's F26 screenshot): `Install for you (user)` / `for all collaborators (project)` /
// `for this repo only (local)` / `Open homepage` / `Back`.
//
// Two rules the AUQ parser paid for and this one inherits:
//   * the footer is the required marker — a tab row alone is prose until Claude Code says the
//     screen takes keys. Note WHICH footer: `Enter to view · Esc to go back` does not match the
//     AUQ footer, which is exactly why no existing parser saw this screen;
//   * the caret row is the only thing the card may claim to know about the TUI's own focus, and
//     every key plan is RELATIVE to it (`pluginSelectPlan`).

import { hintFor, isHintRow, keyHints, offers } from "@/lib/cc-key-hints";
import { stripQuoteBar } from "@/lib/pty-auq";
import type { AuqKeyStep } from "@/lib/pty-auq";

/** The tab row Claude Code draws at the top of the plugin TUI, in its own order. */
export const PLUGIN_TAB_TITLES = [
  "Discover",
  "Installed",
  // B798 (2.1.333): the built-in plugins (spinner words, tips, the busy marks, /diff, extras)
  "Built-in",
  "Marketplaces",
  "Errors",
  "Stats",
] as const;

/** `Esc to go back` — the footer that makes the screen a MENU rather than prose. */
const isPageFooter = (l: string) => offers(l, { esc: "go back" });

/** B585 (9) (QA C36, Claude Code 2.1.329): while the marketplace loads, the screen is the tab row,
 *  `✶ Loading plugins…` and `←/→ to switch · Esc to close` - no row, no `Esc to go back`. */
const isListFooter = (l: string) => offers(l, { esc: "close" });
const LOADING_ROW_RE = /^\s*(?:[✀-➿·*]\s*)?(Loading plugins\b.*)$/u;

/** A plugin row: optional caret, then Claude Code's install marker, then the label. */
const ROW_BULLET = /^(\s*)([>❯▶]?)\s*([◯◉●☐☑✓])\s*(\S.*?)\s*$/;

/** A row of the install-SCOPE menu — the screen the owner's F26 is about. */
const SCOPE_ROW_RE = /install for (?:you|all collaborators|this repo)|open homepage|^back$/i;

/** Any caret row: used only after `SCOPE_ROW_RE` has said the words are a scope choice. */
const PLAIN_ROW = /^(\s*)([>❯▶]?)\s*(\S.*?)\s*$/;

/** Chrome: the box-drawn search field, rules, "more below", warnings, the footer itself. */
const CHROME_RE =
  /^\s*(?:[─-╿]|[↓↑]\s*more|⚠|Type to search)/i;

export interface PluginTuiTab {
  title: string;
  /** true for the tab the TUI is currently showing. */
  current: boolean;
}

export interface PluginTuiRow {
  /** 1-based position IN THE CARD, always dense — never a number the TUI happened to print. */
  index: number;
  label: string;
  /** the indented line Claude Code writes under the row, when it writes one. */
  desc?: string;
  /** true when the TUI's caret sits on this row. */
  selected: boolean;
  /** B798 (2.1.334): the row's mark as drawn - on (✔), off ([ ]), will change (→), add (+) */
  mark?: "on" | "off" | "changing" | "add";
  /** B798: the section it sits in (Interface, Skills, Not used recently) */
  section?: string;
  /** B798: the columns after its name, as drawn ("Plugin · team-skills · 1 skill", "Charts in the transcript") */
  meta?: string;
  /** B798: Claude Code's own note at the row's end ("will turn off") */
  note?: string;
  /** B798: an option's value on an options screen (`◀ true ▶`), changed with ←/→ */
  value?: string;
}

export interface PluginTuiScreen {
  /** B324: a menu is drawn on the same screen (set by the poller, not the parser): the pane keeps
   *  its "question" though the screen he opened himself asks nothing. */
  asks?: boolean;
  tabs: PluginTuiTab[];
  /** the screen's own heading (`Discover plugins (1/312)`), as drawn. */
  heading: string;
  rows: PluginTuiRow[];
  /** true when the rows are the install-SCOPE menu rather than a list of plugins. */
  scopeMenu: boolean;
  /** B585 (9): Claude Code's own loading line (`Loading plugins…`) while it has no rows yet. */
  loading?: string;
  /** B798 (2.1.334): which screen: a tab's list, a plugin's / marketplace's page, a tab of text, an options screen */
  view?: "list" | "details" | "text" | "options";
  /** B798: a page's `Label:  value` rows, as drawn */
  info?: { label: string; value: string }[];
  /** B798: the screen's other text rows, as drawn (a description, a warning, a tab of text) */
  text?: string[];
  /** B798: the search box's hint (`Search built-in plugins…`) */
  search?: string;
  /** B798: `↓ 6 more`, `Changes apply when you close this menu` */
  notes?: string[];
  /** B798: what Claude Code's footer offers on this screen */
  keys?: { toggle: boolean; favorite: "favorite" | "unfavorite" | null; search: boolean; change: boolean; back: string; extra?: { key: string; label: string }[]; inSearch?: boolean };
  /** B798: the footer as drawn */
  footer?: string;
}

/**
 * Read the plugin TUI off a screen. `null` when this is not that screen — the caller then falls
 * through to the question parsers exactly as before.
 */
export function parsePluginTui(lines: string[], above?: () => string[]): PluginTuiScreen | null {
  const clean = lines.map((l) => stripQuoteBar(l ?? "").replace(/\s+$/, ""));
  // B798: Claude Code 2.1.333+ draws /plugin anew (a Built-in tab, `Esc to close`, `✔` / `[ ]` marks)
  const modern = parseModernPluginTui(clean);
  if (modern !== undefined) return modern;
  // B798: a tab taller than the pane (Stats) has its tab row in the scrollback - read with it, only
  // when this screen ends in the 2.1.333+ footer
  const last = clean.filter((l) => l.trim()).pop() ?? "";
  if (above && isHintRow(last, 2) && offers(last, { "←/→": "switch", esc: "close" }) && !clean.some((l) => isTabRow(l))) {
    const back = above().map((l) => stripQuoteBar(l ?? "").replace(/\s+$/, ""));
    const tall = parseModernPluginTui([...back, ...clean]);
    if (tall) return tall;
  }
  const tabRow = clean.findIndex((l) => isTabRow(l));
  if (tabRow < 0) return null;
  if (!clean.some((l) => isPageFooter(l))) {
    // B585 (9): the loading frame - the card is up at once, in Claude Code's own words.
    const loadingAt = clean.findIndex((l, i) => i > tabRow && LOADING_ROW_RE.test(l));
    if (loadingAt < 0 || !clean.some((l, i) => i > loadingAt && isListFooter(l))) return null;
    return {
      tabs: readTabs(clean[tabRow]!, ""),
      heading: "",
      rows: [],
      scopeMenu: false,
      loading: LOADING_ROW_RE.exec(clean[loadingAt]!)![1]!.trim(),
    };
  }
  const footerAt = clean.findIndex((l, i) => i > tabRow && isPageFooter(l));
  const body = clean.slice(tabRow + 1, footerAt < 0 ? clean.length : footerAt);

  const rows: PluginTuiRow[] = [];
  let heading = "";
  for (const line of body) {
    if (!line.trim() || CHROME_RE.test(line) || hintFor(line, "enter") !== null || hintFor(line, "esc") !== null) continue;
    const bullet = ROW_BULLET.exec(line);
    if (bullet) {
      rows.push({ index: rows.length + 1, label: bullet[4]!, selected: Boolean(bullet[2]) });
      continue;
    }
    const plain = PLAIN_ROW.exec(line);
    if (plain && SCOPE_ROW_RE.test(plain[3]!)) {
      rows.push({ index: rows.length + 1, label: plain[3]!, selected: Boolean(plain[2]) });
      continue;
    }
    // Not a row: either the description of the row above (Claude Code indents it) or, at the top
    // of the body, the screen's own heading. Anything else is left on the screen, unclaimed.
    const text = line.trim();
    if (rows.length) {
      if (/^\s{4,}/.test(line)) {
        const last = rows[rows.length - 1]!;
        if (!last.desc) last.desc = text;
      }
      continue;
    }
    if (!heading) heading = text;
  }
  if (!rows.length) return null;
  return {
    tabs: readTabs(clean[tabRow]!, heading),
    heading,
    rows,
    scopeMenu: rows.some((r) => SCOPE_ROW_RE.test(r.label)),
  };
}

/** Is this the tab row? At least three of Claude Code's own tab titles, on one line. */
function isTabRow(line: string): boolean {
  return PLUGIN_TAB_TITLES.filter((t) => new RegExp(`\\b${t}\\b`).test(line)).length >= 3;
}

/**
 * The tabs, and WHICH one the TUI is on.
 *
 * Claude Code marks the current tab with reverse video, and a screen read out of the xterm buffer
 * carries no attributes — so the only mark this may use is a TEXTUAL one. Measured on 2.1.278
 * there is exactly one: the heading names the tab (`Discover plugins (1/312)` under `Discover`).
 * No textual evidence → no tab is claimed current; a guessed highlight is worse than none, which
 * is the AUQ tab strip's own rule.
 */
function readTabs(line: string, heading: string): PluginTuiTab[] {
  return PLUGIN_TAB_TITLES.filter((t) => line.includes(t)).map((title) => ({
    title,
    current:
      new RegExp(`[>❯▶\\[]\\s*${title}`).test(line) ||
      new RegExp(`^${title}\\b`, "i").test(heading),
  }));
}

/**
 * Keys that move the TUI's caret from the row it is on to the row at `targetPos` and act on it.
 *
 * Deliberately the SAME shape as `auqSelectKeys` / `runAuqPlan`: the move and the Enter are
 * separate writes with a repaint gap between them, because a navigation key and its Enter in ONE
 * write reach the TUI as one read and the Enter acts on the pre-move screen (s825, measured twice).
 */
export function pluginSelectPlan(delta: number): AuqKeyStep[] {
  const key = delta >= 0 ? "\x1b[B" : "\x1b[A";
  const steps: AuqKeyStep[] = [];
  if (delta !== 0) steps.push({ keys: key.repeat(Math.abs(delta)), delayMs: 0 });
  steps.push({ keys: "\r", delayMs: steps.length ? 150 : 0 });
  return steps;
}

/** Esc — Claude Code's own way out of the plugin TUI ("Esc to go back"). One key, CC's own. */
export function pluginBackPlan(): AuqKeyStep[] {
  return [{ keys: "\x1b", delayMs: 0 }];
}

// ---------------------------------------------------------------------------------------------
// B798 (cc-update 2.1.334, D0082: every tab, row, page and key walked live first; fixtures
// plugin-*-2.1.334). Claude Code 2.1.333+ draws /plugin anew:
//
//   Plugins  Discover   Installed   Built-in   Marketplaces   Errors   Stats   <- the tab row
//   ╭──╮ │ ⌕ Search built-in plugins… │ ╰──╯                                  <- names the tab drawn
//     Interface                                                               <- a section (col 4)
//   ❯ ✔ Spinner verbs      The words beside the spinner                       <- caret 2, mark 4
//     → Spinner tips       The tip line under the spinner       will turn off <- Space'd: pending
//     ↓ 6 more
//   Changes apply when you close this menu
//   ↑/↓ to navigate · ←/→ to switch · Space to toggle · f to favorite · / to search · Enter to select · Esc to close
//
// Discover's rows are `[ ] name   meta` with a description row under each; Marketplaces' `+ Add
// marketplace` and `✔ name  meta` with a source row; Errors and Stats are text. Enter on a row
// opens its page: the name, `Label:  value` rows, text, then actions at caret 2 / label 4 (the
// install scopes, Disable plugin, Configure options, Browse plugins...) and `Esc to go back`.
// Configure options is an options screen: `❯ Auto charts   ◀ true ▶`, `←/→ to change`, Esc to
// cancel. Esc on a list closes /plugin; on a page it goes back. `undefined` = not this layout (the
// pre-2.1.333 reader above takes it); `null` = this layout's tab row with nothing readable yet.
const isModernFooter = (l: string) => offers(l, { esc: ["close", "go back", "cancel", "clear"] });
const MODERN_ROW_RE = /^ {2}([❯ ]) (\[[ ✔x]\]|✔|→|←|\+) (\S.*)$/;
const MODERN_ACTION_RE = /^ {2}([❯ ]) {1,3}(\S.*)$/;
const SEARCH_RE = /^\s*│?\s*⌕\s*(.*?)\s*│?\s*$/;
// a page's `Label:  value` row: a label of one or two words (a sentence with a colon is text)
const INFO_RE = /^ {2}([A-Z][A-Za-z]*(?: [A-Za-z]+)?):\s+(\S.*)$/;
// the box's hint names the tab; while it holds his words it names nothing (no tab is claimed)
const SEARCH_TABS: [RegExp, string][] = [
  [/^Search plugins/i, "Discover"],
  [/^Search installed/i, "Installed"],
  [/^Search built-in/i, "Built-in"],
];

function splitColumns(rest: string): { label: string; meta?: string; note?: string } {
  const cols = rest.split(/\s{2,}/).map((c) => c.trim()).filter(Boolean);
  const label = cols.shift() ?? rest.trim();
  let note: string | undefined;
  if (cols.length && /^will turn (?:on|off)$|^will (?:install|uninstall|update)/i.test(cols[cols.length - 1]!)) note = cols.pop();
  return { label, ...(cols.length ? { meta: cols.join(" · ") } : {}), ...(note ? { note } : {}) };
}

function parseModernPluginTui(clean: string[]): PluginTuiScreen | null | undefined {
  const tabRow = clean.findIndex((l) => isTabRow(l) && l.includes("Built-in"));
  if (tabRow < 0) return undefined;
  let foot = -1;
  for (let i = clean.length - 1; i > tabRow; i--) {
    if (isModernFooter(clean[i]!)) {
      foot = i;
      break;
    }
  }
  if (foot < 0) {
    // B798: a tab taller than a pane is drawn from its top, its footer below the screen (as /sandbox's
    // Config, qa-run C56): read only, the tab row's keys - a text view, if no caret and no search box
    const lastRow = clean.reduce((a, l, i) => (l.trim() ? i : a), -1);
    const tail = clean.slice(tabRow + 1).filter((l) => l.trim());
    if (lastRow >= clean.length - 2 && tail.length >= 4 && !tail.some((l) => /❯|⌕|[↑↓←→].*\bto\b/.test(l) || hintFor(l, "esc") !== null)) {
      return {
        tabs: PLUGIN_TAB_TITLES.filter((t) => clean[tabRow]!.includes(t)).map((title) => ({ title, current: title === "Stats" && tail.some((l) => /^\s*context = /.test(l)) })),
        heading: "",
        rows: [],
        scopeMenu: false,
        view: "text",
        text: tail.map((l) => l.trim()),
        keys: { toggle: false, favorite: null, search: false, change: false, back: "Close" },
        footer: "",
      };
    }
    return undefined; // the loading frame and older shapes: the reader above
  }
  const footer = clean[foot]!.trim();
  const esc = hintFor(footer, "esc");
  const favorite = hintFor(footer, "f");
  const keys = {
    toggle: offers(footer, { space: "toggle" }),
    favorite: favorite === "unfavorite" ? ("unfavorite" as const) : favorite === "favorite" ? ("favorite" as const) : null,
    search: offers(footer, { "/": "search" }),
    change: offers(footer, { "←/→": "change" }),
    back: esc === "go back" ? "Back" : esc === "cancel" ? "Cancel" : esc === "clear" ? "Clear" : "Close",
    // B798 (qa-run C58): typing a search leaves the keys in the search box (`↓ to navigate · Esc to
    // clear`): a row is reached with ↓ first, and Esc clears the search before it closes anything
    inSearch: esc === "clear",
    // any other one-letter key the footer offers for the row under the caret (Marketplaces' `u to
    // update · d to turn off`, measured on 2.1.334 with a marketplace selected), as Claude Code words it
    extra: keyHints(footer)
      .filter((h) => /^[a-z]$/.test(h.key) && h.key !== "f")
      .map((h) => ({ key: h.key, label: h.does.replace(/^./, (c) => c.toUpperCase()) })),
  };
  const body = clean.slice(tabRow + 1, foot);
  let search: string | undefined;
  const notes: string[] = [];
  const text: string[] = [];
  const info: { label: string; value: string }[] = [];
  const rows: PluginTuiRow[] = [];
  let section: string | undefined;
  let heading = "";
  const caretPlain = body.findIndex((l) => /^ {2}❯ {1,3}\S/.test(l) && !MODERN_ROW_RE.test(l));
  const isPage = caretPlain >= 0;
  // a page: its actions are the caret row and its siblings at the label's column
  let actFirst = -1;
  let actLast = -1;
  if (isPage) {
    actFirst = caretPlain;
    while (actFirst > 0 && /^ {4}\S/.test(body[actFirst - 1]!) && !INFO_RE.test(body[actFirst - 1]!)) actFirst--;
    actLast = caretPlain;
    // an options screen leaves a blank row before its Save
    for (let j = actLast + 1; j < body.length; j++) {
      if (/^ {4}\S/.test(body[j]!)) actLast = j;
      else if (body[j]!.trim() !== "" || !/^ {4}\S/.test(body[j + 1] ?? "")) break;
    }
  }
  for (let i = 0; i < body.length; i++) {
    const line = body[i]!;
    if (!line.trim() || /^\s*[╭╰]/.test(line) || /^[\s─━▔]+$/.test(line)) continue;
    const box = SEARCH_RE.exec(line);
    if (box) {
      search = box[1]!.replace(/│.*$/, "").trim();
      continue;
    }
    if (/^\s*[↓↑]\s*\d+\s+more\b/.test(line) || /^\s*Changes apply when/i.test(line)) {
      notes.push(line.trim());
      continue;
    }
    if (isPage && i >= actFirst && i <= actLast) {
      const m = MODERN_ACTION_RE.exec(line) ?? /^ {4}(\S.*)$/.exec(line);
      const raw = (m ? m[m.length - 1]! : line).trim();
      const val = /^(.*?)\s{2,}◀\s*(.*?)\s*▶$/.exec(raw);
      rows.push({ index: rows.length + 1, label: (val ? val[1]! : raw).trim(), selected: /^ {2}❯/.test(line), ...(val ? { value: val[2]!.trim() } : {}) });
      continue;
    }
    const row = isPage ? null : MODERN_ROW_RE.exec(line);
    if (row) {
      const mark = row[2]!;
      const cols = splitColumns(row[3]!);
      rows.push({
        index: rows.length + 1,
        ...cols,
        selected: row[1] === "❯",
        mark: mark === "✔" || mark === "[✔]" || mark === "[x]" ? "on" : mark === "[ ]" ? "off" : mark === "+" ? "add" : "changing",
        ...(section ? { section } : {}),
      });
      continue;
    }
    if (!isPage && rows.length && /^ {6,}\S/.test(line)) {
      const last = rows[rows.length - 1]!;
      if (!last.desc) last.desc = line.trim();
      continue;
    }
    if (!isPage && /^ {4}\S/.test(line) && !/^ {4}\S.*\s{2,}\S/.test(line)) {
      section = line.trim();
      continue;
    }
    const kv = INFO_RE.exec(line);
    if (isPage && kv && i < actFirst) {
      info.push({ label: kv[1]!.trim(), value: kv[2]!.trim() });
      continue;
    }
    if (isPage && info.length && i < actFirst && /^ {6,}\S/.test(line)) {
      info[info.length - 1]!.value += ` · ${line.trim()}`;
      continue;
    }
    if (isPage && !heading && i < actFirst && !info.length) {
      heading = line.trim();
      continue;
    }
    text.push(line.trim());
  }
  const listTab = SEARCH_TABS.find(([re]) => search && re.test(search))?.[1];
  const shownTab =
    listTab ??
    (!isPage && rows.some((r) => r.mark === "add" && /add marketplace/i.test(r.label)) ? "Marketplaces" : undefined) ??
    (!isPage && !rows.length && text.some((t) => /plugin errors?\b/i.test(t)) ? "Errors" : undefined) ??
    (!isPage && !rows.length && text.some((t) => /^context = /.test(t)) ? "Stats" : undefined);
  const tabs = PLUGIN_TAB_TITLES.filter((t) => clean[tabRow]!.includes(t)).map((title) => ({ title, current: title === shownTab }));
  const view: PluginTuiScreen["view"] = keys.change ? "options" : isPage ? "details" : rows.length ? "list" : "text";
  if (view === "text" && !text.length) return null;
  return {
    tabs,
    heading,
    rows,
    scopeMenu: rows.some((r) => SCOPE_ROW_RE.test(r.label)),
    view,
    ...(info.length ? { info } : {}),
    ...(text.length ? { text } : {}),
    ...(search ? { search } : {}),
    ...(notes.length ? { notes } : {}),
    keys,
    footer,
  };
}

/** B798: move the caret by `delta` rows and press `key` (Space toggles, f favorites) - separate writes. */
export function pluginKeyAtPlan(delta: number, key: string): AuqKeyStep[] {
  const steps: AuqKeyStep[] = [];
  if (delta !== 0) steps.push({ keys: (delta > 0 ? "\x1b[B" : "\x1b[A").repeat(Math.abs(delta)), delayMs: 0 });
  steps.push({ keys: key, delayMs: steps.length ? 150 : 0 });
  return steps;
}

/** B798: a tab by its distance (←/→), or an option's value by steps (`←/→ to change`). */
export function pluginArrowPlan(delta: number, caretDelta = 0): AuqKeyStep[] {
  const steps: AuqKeyStep[] = [];
  if (caretDelta !== 0) steps.push({ keys: (caretDelta > 0 ? "\x1b[B" : "\x1b[A").repeat(Math.abs(caretDelta)), delayMs: 0 });
  if (delta !== 0) steps.push({ keys: (delta > 0 ? "\x1b[C" : "\x1b[D").repeat(Math.abs(delta)), delayMs: steps.length ? 150 : 0 });
  return steps;
}

/** B798: Claude Code's search - `/`, then the words (it filters as they are typed). */
export function pluginSearchPlan(text: string): AuqKeyStep[] {
  return [
    { keys: "/", delayMs: 0 },
    { keys: text, delayMs: 150 },
  ];
}

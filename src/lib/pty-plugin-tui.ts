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

import { stripQuoteBar } from "@/lib/pty-auq";
import type { AuqKeyStep } from "@/lib/pty-auq";

/** The tab row Claude Code draws at the top of the plugin TUI, in its own order. */
export const PLUGIN_TAB_TITLES = [
  "Discover",
  "Installed",
  "Marketplaces",
  "Errors",
  "Stats",
] as const;

/** `Esc to go back` — the footer that makes the screen a MENU rather than prose. */
const PLUGIN_FOOTER_RE = /Esc to go back/i;

/** B585 (9) (QA C36, Claude Code 2.1.329): while the marketplace loads, the screen is the tab row,
 *  `✶ Loading plugins…` and `←/→ to switch · Esc to close` - no row, no `Esc to go back`. */
const LOADING_FOOTER_RE = /Esc to close/i;
const LOADING_ROW_RE = /^\s*(?:[✀-➿·*]\s*)?(Loading plugins\b.*)$/u;

/** A plugin row: optional caret, then Claude Code's install marker, then the label. */
const ROW_BULLET = /^(\s*)([>❯▶]?)\s*([◯◉●☐☑✓])\s*(\S.*?)\s*$/;

/** A row of the install-SCOPE menu — the screen the owner's F26 is about. */
const SCOPE_ROW_RE = /install for (?:you|all collaborators|this repo)|open homepage|^back$/i;

/** Any caret row: used only after `SCOPE_ROW_RE` has said the words are a scope choice. */
const PLAIN_ROW = /^(\s*)([>❯▶]?)\s*(\S.*?)\s*$/;

/** Chrome: the box-drawn search field, rules, "more below", warnings, the footer itself. */
const CHROME_RE =
  /^\s*(?:[─-╿]|[↓↑]\s*more|⚠|Type to search|Enter to (?:select|view)|Esc to)/;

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
}

/**
 * Read the plugin TUI off a screen. `null` when this is not that screen — the caller then falls
 * through to the question parsers exactly as before.
 */
export function parsePluginTui(lines: string[]): PluginTuiScreen | null {
  const clean = lines.map((l) => stripQuoteBar(l ?? "").replace(/\s+$/, ""));
  const tabRow = clean.findIndex((l) => isTabRow(l));
  if (tabRow < 0) return null;
  if (!clean.some((l) => PLUGIN_FOOTER_RE.test(l))) {
    // B585 (9): the loading frame - the card is up at once, in Claude Code's own words.
    const loadingAt = clean.findIndex((l, i) => i > tabRow && LOADING_ROW_RE.test(l));
    if (loadingAt < 0 || !clean.some((l, i) => i > loadingAt && LOADING_FOOTER_RE.test(l))) return null;
    return {
      tabs: readTabs(clean[tabRow]!, ""),
      heading: "",
      rows: [],
      scopeMenu: false,
      loading: LOADING_ROW_RE.exec(clean[loadingAt]!)![1]!.trim(),
    };
  }
  const footerAt = clean.findIndex((l, i) => i > tabRow && PLUGIN_FOOTER_RE.test(l));
  const body = clean.slice(tabRow + 1, footerAt < 0 ? clean.length : footerAt);

  const rows: PluginTuiRow[] = [];
  let heading = "";
  for (const line of body) {
    if (!line.trim() || CHROME_RE.test(line)) continue;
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

/** Keys that move the TUI between its tabs (→ / ←), by how many tabs to travel. */
export function pluginTabPlan(delta: number): AuqKeyStep[] {
  if (delta === 0) return [];
  const key = delta > 0 ? "\x1b[C" : "\x1b[D";
  return [{ keys: key.repeat(Math.abs(delta)), delayMs: 0 }];
}

/** Esc — Claude Code's own way out of the plugin TUI ("Esc to go back"). One key, CC's own. */
export function pluginBackPlan(): AuqKeyStep[] {
  return [{ keys: "\x1b", delayMs: 0 }];
}

/**
 * s835 — what the launcher reads out of the PTY buffer is CLAUDE CODE'S OWN UI, and nothing else.
 *
 * WHAT THIS FILE USED TO DO (s790): it parsed the pane's whole statusline — context %, the 5h / 7d
 * windows, credits, message age, model and effort — out of the text rendered in the hidden xterm.
 * That text is produced by the operator's own `statusLine` command. On a CLEAN Claude Code install
 * there is no such command, so every one of those figures was silently unavailable to anybody but
 * this machine's owner — a harness dependency inside a tool that must work as a generic wrapper
 * (owner rule, s835).
 *
 * WHERE THOSE FIGURES COME FROM NOW:
 *   · context %, model, effort, credits, message age -> the TRANSCRIPT (every install writes it);
 *   · the 5h / 7d windows -> the launcher's own usage-API reader (`quota.rs`), which uses Claude
 *     Code's credentials and needs no configuration at all.
 *
 * WHAT REMAINS HERE is only what Claude Code itself draws in its footer, identically on every
 * install and configurable by nobody:
 *   · the permission-mode footer (`⏵⏵ accept edits on`, `⏸ plan mode on`, …);
 *   · the usage-limit banner (parsed in `cc-usage-limit.ts`, which imports `stripAnsi` from here).
 */

// Type-only, so it is erased at build time and the pair does not become a runtime cycle
// (`cc-usage-limit.ts` imports `stripAnsi` from here).
import type { CcUsageLimit } from "./cc-usage-limit";
import { isPromptRule } from "./prompt-rule";
import { NUMBERED_CARET_RE, findComposerBlock } from "./pty-activity";

export interface CcStatus {
  /** s825-fix2 C3 — the permission mode Claude Code is REALLY in, read from its own footer.
   *  `null` = no mode footer on screen, which is how CC renders plain `default`. */
  permissionMode: CcPermissionMode | null;
  /** s829 (#5) — Claude Code's usage-limit banner, when one is on screen. `null` = none, which is
   *  the normal case. Parsed by `cc-usage-limit.ts` out of the same buffer. */
  usageLimit: CcUsageLimit | null;
  /** B510 (reports 2026-11-08-1351 / -1355) - a plugin's pinned status line (a mod's `$.ui.status`),
   *  which Claude Code draws under its prompt as `⚠ <plugin>: <text>`. `null` = none on screen. */
  modStatus: CcModStatus | null;
}

export interface CcModStatus {
  plugin: string;
  text: string;
}

/** The modes CC cycles through with shift+tab (its own `--permission-mode` vocabulary).
 *
 *  s829 (worker AC) — `auto` was MISSING, and its absence was not a cosmetic gap: CC draws
 *  `⏵⏵ auto mode on` for it, no branch here matched, `findPermissionMode` returned `null`, and
 *  `null` is exactly how CC renders plain `default`. So an auto-mode session — one where a
 *  classifier approves tool calls without asking — read on the launcher's statusline as `ask`.
 *  The bar understated what the session was allowed to do, which is the one thing it must never do.
 *
 *  KNOW, from the installed bundles rather than from a live session: the footer label table is a
 *  string literal in both 2.1.263 and 2.1.270 —
 *  `[{label:"default",…},{label:"accept edits on",…},{label:"plan mode on",…},{label:"auto mode on",…}]`
 *  — and the mode enum beside it is `["acceptEdits","auto","bypassPermissions","default","dontAsk","plan"]`
 *  with `manual` aliased to `default`. `dontAsk` is deliberately NOT modelled: it has no entry in
 *  that label table, and the only prose around it in the bundle is about non-interactive sessions
 *  ("no interactive permission prompt (e.g. auto-mode classifier, dontAsk mode, headless-agent
 *  auto-deny)"). A mode with no footer cannot be read from a footer; inventing a branch for it
 *  would be a parser that can only ever be wrong. */
export type CcPermissionMode = "default" | "acceptEdits" | "plan" | "bypassPermissions" | "auto";

/** s825-fix2 C3 — the ONLY source of truth for the permission mode.
 *
 *  The s825 sweep settled where it is not: the JSONL carries `permission-mode` records that all
 *  said `default` (3/3) while the TUI footer had cycled to `⏸ plan mode on`, and the launcher's own
 *  banner was pure optimism — set the moment `/plan` was typed, never cleared, surviving plan exit,
 *  the session's close and a new session. CC prints this footer only when the mode is NOT plain
 *  default, so an absent footer is itself the answer. */
//
//  s829 (T1728) — ANCHORED at the start of the row, and the width cap raised to the terminal's.
//  The parser-drift gate fed it the s827 LIVE capture and got `null`: CC's real footer is
//  `⏵⏵ bypass permissions on (shift+tab to cycle) · /tasks to see subagents · ← for agents`,
//  86 columns once the agents chip is on it — past the old 80-char cap. So on every screen that
//  had agents running, the ONLY source of truth for the permission mode reported "no footer",
//  which the UI reads as plain `default`. The cap was doing the prose-rejection job alone; the
//  `^[^A-Za-z0-9]{0,4}` anchor (the TUI's glyph prefix, `⏵⏵ ` / `⏸ `) does it properly, exactly
//  as `cc-usage-limit.ts`'s REACHED_RE does for the sibling surface, and 240 is then just the
//  200-column PTY's own width.
const MODE_FOOTERS: ReadonlyArray<readonly [RegExp, CcPermissionMode]> = [
  [/^[^A-Za-z0-9]{0,4}\s*plan mode on\b/i, "plan"],
  [/^[^A-Za-z0-9]{0,4}\s*accept edits on\b/i, "acceptEdits"],
  [/^[^A-Za-z0-9]{0,4}\s*bypass permissions on\b/i, "bypassPermissions"],
  // s829 — the fourth cycled mode. `auto mode on` shares `accept edits on`'s `⏵⏵` glyph in CC's
  // own label table, so the anchor prefix is the same; only the words differ.
  [/^[^A-Za-z0-9]{0,4}\s*auto mode on\b/i, "auto"],
  [/^[^A-Za-z0-9]{0,4}\s*manual mode on\b/i, "default"],
];

/** Scan a buffer snapshot bottom-up for CC's permission-mode footer. `null` = none on screen. */
export function findPermissionMode(lines: string[]): CcPermissionMode | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    const clean = stripAnsi(lines[i] ?? "").trim();
    if (!clean) continue;
    // A footer is a status row, never prose about one — the launcher's own transcript can quote
    // these strings back at us (this file's commit message does). The row-start anchor below is
    // what rejects prose; this cap is only the terminal's own width.
    if (clean.length > 240) continue;
    for (const [re, mode] of MODE_FOOTERS) if (re.test(clean)) return mode;
  }
  return null;
}

/**
 * B585 (12): the mode as the pane publishes it. With the prompt box on screen only the rows UNDER it
 * are read (a reply row such as `  plan mode on this branch…` matched the bottom-up scan). With no
 * box a dialog covers Claude Code's footer (the plan-approval prompt itself): the footer was not
 * read, so the last known mode stands - the plan banner dropped exactly while the plan was asked
 * about. Nothing kept: no mode (review 6).
 */
export function readPermissionMode(
  lines: string[],
  prev: CcPermissionMode | null | undefined,
): CcPermissionMode | null {
  const box = findComposerBlock(lines);
  // a caret option row under a rule (`❯ 1. Yes`) is a dialog, not the prompt box
  if (box && !NUMBERED_CARET_RE.test(lines[box.row] ?? "")) return findPermissionMode(lines.slice(closingRuleRow(lines, box.row) + 1));
  // B585 review (6): no box and nothing kept (a fresh pane, or Claude Code exited and its entry was
  // cleared) is no mode - the rows left on screen are conversation, never the footer
  return prev ?? null;
}

/** B585 review (7): the row of the prompt box's CLOSING rule (the first rule under its prompt line),
 *  so his draft inside the box ("plan mode on …" typed on its second line) is never read as the
 *  footer; no closing rule = the last row (nothing under it is read). */
export function closingRuleRow(lines: string[], promptRow: number): number {
  for (let i = promptRow + 1; i < lines.length; i++) if (isPromptRule(lines[i] ?? "")) return i;
  return lines.length - 1;
}

/**
 * B510: a mod's pinned status line, read under the LAST prompt-box rule (what is above it is the
 * conversation). Captured on 2.1.319 from the raw screen (report 2026-11-08-1355):
 *
 *   ⚠ demo-plugin: run: task 5 of 25, fix E1 after the review of task 2, 0 min; review of task 4 running
 *   ⏵⏵ bypass permissions on · 1 shell, 1 monitor · ← 7 agents
 *
 * The plugin passes only the text; Claude Code adds `⚠ <plugin>: `. A plugin name has no spaces,
 * which keeps a statusLine script's own `⚠ 7d over budget: ...` out.
 */
const MOD_STATUS_RE = /^⚠\s+([A-Za-z0-9][\w.-]{0,63}):\s+(\S.*)$/;
const PROMPT_RULE_RE = /^[─━]{20,}$/;

export function findModStatus(lines: string[]): CcModStatus | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    const clean = stripAnsi(lines[i] ?? "").trim();
    // B530: a named session's rule carries its name
    if (PROMPT_RULE_RE.test(clean) || isPromptRule(clean, 20)) return null;
    const m = MOD_STATUS_RE.exec(clean);
    if (m) return { plugin: m[1]!, text: m[2]!.trim() };
  }
  return null;
}

export const EMPTY_CC_STATUS: CcStatus = {
  permissionMode: null,
  usageLimit: null,
  modStatus: null,
};

/** Strip ANSI SGR sequences — the buffer carries the coloured form. */
export function stripAnsi(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/\[[0-9;]*m/g, "");
}





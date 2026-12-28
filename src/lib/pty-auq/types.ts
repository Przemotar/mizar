// The shapes the AskUserQuestion / permission parsers produce.
// B83: split out of `lib/pty-auq.ts`; import from `@/lib/pty-auq`.
import type { LoginScreenData } from "@/lib/cc-login";

export interface AuqOption {
  index: number;
  label: string;
  desc?: string;
  /** true when the '>' caret sits on this option (currently highlighted). */
  selected: boolean;
  /** multi-select only: the checkbox state ([x]=true / [ ]=false). undefined for single-select. */
  checked?: boolean;
  /** T1777 — the option's own schematic from the tool_use input (`options[].preview`). Claude Code
   *  draws it in a panel BESIDE the list, which is exactly what broke a screen-parsed card: a row
   *  then holds option text AND a slice of that panel. Read from the payload, never the screen. */
  preview?: string;
}

export interface AuqMenu {
  /** `askKey` of the terminal's own reading this menu was drawn from (the words may be the transcript's). A key
   *  the card sends is for this request only; absent = the screen has not shown it yet. */
  screenKey?: string;
  /** B851 (2.1.339+): a multi-select with its Next / Submit row under the last option (no chat row). */
  buttonRow?: boolean;
  /** B883: the screen is of a Claude Code that draws no "Chat about this" (2.1.339+): the card must not
   *  offer it. Read off the screen, as a typed answer takes the place of every other mark. */
  noChatRow?: boolean;
  header: string;
  options: AuqOption[];
  /** multi-question tab titles (e.g. ["Session start","Outreach","Training"]) or null if single. */
  tabTitles: string[] | null;
  /** B585 (24a): a single question's own header chip (`☐ Fruit`, the payload's `header`); a form
   *  of several questions carries its headers in `tabTitles` instead. */
  topic?: string;
  /** L15 - WHICH of `tabTitles` this menu is, 0-based, when the payload says so. The card lights
   *  that tab in its strip; absent = the source could not know (a screen-only parse). */
  tabIndex?: number;
  /** claude's text written just before the question (from the buffer) — it isn't in the JSONL yet
   *  while the turn is paused at the AUQ, so the custom UI would otherwise miss it. */
  preamble?: string;
  /** s842 obs 28 — the WHOLE assistant message that precedes the question, read off the screen.
   *
   *  `preamble` is the question's own block (the lines between the options and the first blank
   *  above them, by design since s825 F9). This is the different thing the owner lost: the
   *  message Claude wrote BEFORE calling the tool. MEASURED (audit instance, 2026-09-15 23:59,
   *  CC 2.1.273, direct PTY): while a turn is paused on an AskUserQuestion the session's
   *  `<uuid>.jsonl` holds the user record and NOTHING else — no assistant text, no tool_use — so
   *  the pane, whose only content channel is that transcript, has no copy of it at all. The
   *  terminal has it; that is why he saw the message there and not in the launcher. */
  pendingText?: string;
  /** true when options render checkboxes ([ ]) → multi-select (toggle several, then Submit). */
  multiSelect: boolean;
  /** s813: which parser produced this menu — lets the UI treat special dialogs differently and
   *  lets instrumentation name what it captured. Absent = the standard AUQ parser. */
  source?: "resume-dialog" | "trust-dialog" | "mcp-server-dialog" | "scope-confirm" | "first-run" | "unreadable" | "permission" | "login";
  /** B890: source "unreadable", and Claude Code itself takes no answer yet: its input line holds unsent
   *  text ("Send or clear your message to answer", 2.1.339+). This is that text; the card offers to move it. */
  held?: string;
  /** B890: more is in that line than the screen's text says (rows after a blank one). */
  heldCut?: boolean;
  /** B517: Claude Code's /login screen (source "login"): its step, the sign-in URL, a refused code's reason. */
  login?: LoginScreenData;
  /** T1853 - what a Claude Code PERMISSION prompt is asking to approve (source "permission"). */
  permission?: PermissionContext;
  /** B585 second review (D): a permission card's file excerpt (`preamble`) is whole - both of Claude
   *  Code's `╌` rules were on screen around it. */
  excerptWhole?: boolean;
  /** B250 A8: the review step of a multi-question form - each question with the answer it will
   *  submit, as Claude Code lists them above "Ready to submit your answers?". */
  review?: AuqReviewAnswer[];
  /** B250 A3: a caution Claude Code prints inside a start-up dialog (the trust screen's "This folder
   *  pre-approves N tool permissions"), as drawn; the card shows it as a warning. */
  warning?: DialogWarning;
}

/** B250 A8: one row of the review step ("Which colour for the header?" -> "Blue"). */
export interface AuqReviewAnswer {
  question: string;
  answer: string;
}

/** B250 A3: a start-up dialog's ⚠ block, split the way Claude Code draws it. */
export interface DialogWarning {
  /** "This folder pre-approves 3 tool permissions in .claude/settings.json:" (without the ⚠). */
  title: string;
  /** the permissions it lists ("Bash(sleep:*), Bash(seq:*), and Bash(node:*)"); null = none drawn. */
  items: string | null;
  /** "These will apply without asking. Only proceed if you trust this configuration." */
  note: string | null;
}

/** The start-up dialogs Claude Code shows before a session runs (the session waits on them). */
export const STARTUP_DIALOG_SOURCES: ReadonlySet<NonNullable<AuqMenu["source"]>> = new Set([
  "trust-dialog",
  "first-run",
  "mcp-server-dialog",
  "resume-dialog",
]);

/** T1853 (owner s850 20:27) - the parts of Claude Code's own permission prompt the operator judges
 *  it by. Every field is what the terminal drew; null = not on screen (never a guess). */
export interface PermissionContext {
  /** the prompt's title row without the agent part, e.g. "Bash command". */
  tool: string | null;
  /** "ui-worker" for "Bash command · from the ui-worker agent"; null = the main session asks. */
  agent: string | null;
  /** the command / path rows, row for row as drawn (common indent removed). */
  command: string | null;
  /** the tool call's own description line ("Stop my pid, restore config, ..."). */
  description: string | null;
  /** the line Claude Code adds to explain the prompt ("Dangerous rm operation on critical path: C:/demo"). */
  reason: string | null;
  /** B375: an MCP tool's own description ("About the <server> - <tool>: ..."), neutral text. */
  about?: string | null;
  /** B55: "Claude Code will automatically deny this request in 1:29, to avoid blocking progress
   *  on an unattended session" (2.1.289) - the countdown as drawn, ticking with the screen. */
  autoDeny?: string | null;
  /** B70: this prompt's place among the prompts waiting at once ("1 of 3" on CC's title row,
   *  2.1.286+). Absent when one prompt waits. */
  stack?: PermissionStack;
  /** B250 A19: Claude Code's footer offers `Tab to amend` (absent on 2.1.303's Bash prompt). */
  amend?: boolean;
  /** B585 review (8): the title row is off screen and `tool` was read from the question - nothing on
   *  screen says whether the main session or a subagent asks. */
  titleOffScreen?: boolean;
  /** B585 (5, 6): a Write's whole file from its proven open call (the witness). Absent = the
   *  screen's excerpt. */
  file?: PermissionFile;
}

/** B585 (5, 6): the file a permission card asks about, from the open tool call. */
export interface PermissionFile {
  /** "Create file long.txt" - Claude Code's title row with the file's name. */
  title: string;
  /** the file's name, "long.txt". */
  name: string;
  /** the path as the call names it. */
  path: string;
  /** every row numbered (`  1 row 1`). */
  text: string;
  lineCount: number;
}

export interface PermissionStack {
  /** 1-based: which of the waiting prompts this one is. */
  index: number;
  total: number;
}

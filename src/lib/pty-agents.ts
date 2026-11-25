// s827 (C9) — Claude Code's LIVE agents strip, read from the hidden xterm buffer.
//
// Why the buffer and not the transcript: measured on CC 2.1.263, a `Task` dispatch now returns
// "Async agent launched successfully" and the parent transcript carries only that tool_result, so
// the launcher's transcript-derived `SubagentStrip` showed nothing while two agents were plainly
// running. The TUI knows: under its footer it draws one row per agent, and the footer itself
// advertises the way in (`← for agents`).
//
// Captured verbatim from a live Haiku session (two agents dispatched in one message):
//
//   ⏵⏵ bypass permissions on (shift+tab to cycle) · /tasks to see subagents · ← for agents
//   ● main
//   ◯ general-purpose  Run python3 sleep 90 and reply DONE-s827            31s · ↓ 26.0k tokens
//   ◯ general-purpose  Run python3 sleep 90 and reply DONE-s827            30s · ↓ 26.1k tokens
//
// Note the glyph: `◯` (U+25EF, LARGE CIRCLE), not the `○` the card guessed — reading the real
// buffer instead of the spec is the whole point of this parser.

import { findComposerBlock, rowsBelowComposer } from "./pty-activity";

export interface PtyAgentRow {
  /** agent type as CC names it (`general-purpose`, a configured agent's name, …). */
  type: string;
  /** what it is doing — CC prints the dispatch's short description here. */
  activity: string;
  /** elapsed, verbatim from the TUI (`31s`, `1m 22s`). Never re-computed: the TUI owns this clock. */
  elapsed: string;
  /** tokens streamed down, verbatim (`26.0k`) — absent when the TUI has not printed it yet. */
  tokens?: string;
  /** true for the row the TUI's caret sits on (`●` instead of `◯`). */
  focused: boolean;
}

export interface PtyAgentsStrip {
  /** rows below `● main`, top to bottom. */
  rows: PtyAgentRow[];
  /** true when the footer advertises the `←` route into CC's agents view, in ANY of its 3 forms. */
  attachable: boolean;
  /** true when the footer's form is `← N done` — agents ran, none is live. `←` will NOT attach. */
  doneOnly: boolean;
  /** true when CC's "Background this session?" dialog is on screen — the WRONG outcome of `←`. */
  backgroundDialog: boolean;
  /**
   * B13 (measured on CC 2.1.284): while the list itself has the keyboard (`↓` from an empty prompt),
   * CC draws a `❯` caret in front of one row. 0 = `main`, n = `rows[n - 1]`; absent = no caret.
   */
  caret?: number;
}

const CARET_RE = /^\s*❯/;
const MAIN_RE = /^\s*(❯\s*)?[●◯○]\s*main\s*$/;

// s829 (#6) — `← for agents` is ONE of THREE forms the footer takes, and the parser only knew that
// one. The footer chip is a single component with three branches; from the 2.1.269 bundle:
//
//   if (mounted && (needsInput===0 || needsInput===undefined) && doneCount>0)   → `← <N> done`
//   if (!mounted || needsInput===undefined || needsInput===0)                   → `← for agents`
//   otherwise                                                                   → `← <N> agent(s)`
//
// The third branch is the one that fires while agents are WAITING ON THE OPERATOR — precisely when
// he most needs the way in — and the old regex went silent on it, hiding the button. The `done`
// branch is the state the s827 sweep actually measured (`←` answered with "Background this
// session?" because every agent had finished), so recognising it is what lets the gate below refuse
// instead of sending a key that backgrounds his session.
const FOOTER_ATTACH_RE = /←\s*(?:for agents\b|\d+\s*(?:agents?\b|done\b))/;
/** The footer's `← N done` branch: agents exist, but none is live to attach to. */
const FOOTER_DONE_ONLY_RE = /←\s*\d+\s*done\b/;

/**
 * The dialog `←` opens when there is nothing to attach to — measured live in s827, and the exact
 * title string in the 2.1.269 bundle (`e(me,{title:"Background this session?",…})`).
 *
 * Detecting it is not cosmetic: that dialog's default action moves the operator's session to the
 * background, so a launcher that sends `←` blind and then shows nothing has put a destructive
 * prompt on a screen the operator is not looking at.
 */
const BACKGROUND_DIALOG_RE = /Background this session\?/i;

export function looksLikeBackgroundDialog(lines: string[]): boolean {
  return lines.some((l) => BACKGROUND_DIALOG_RE.test(l));
}
// `<glyph> <type>  <activity>   <elapsed> · ↓ <tokens> tokens` — two+ spaces separate the columns,
// and the tail is optional because a just-dispatched agent has no figures yet.
const ROW_RE =
  /^\s*(?:❯\s*)?([●◯○])\s+(\S+)\s{2,}(.*?)(?:\s{2,}(\d+m\s*\d*s|\d+s|\d+m)\s*·\s*↓\s*([\d.]+[kKmM]?)\s*tokens?)?\s*$/;

/**
 * Parse the agents strip out of a screen dump. `null` when the screen has no strip — which is the
 * normal case, so callers must treat it as "no agents", never as an error.
 */
export function parseAgentsStrip(lines: string[]): PtyAgentsStrip | null {
  let mainIdx = lines.findIndex((l) => MAIN_RE.test(l));
  if (mainIdx === -1) {
    // B585 (24b), qa/C06 08-seen: Claude Code also draws its agent rows straight under the footer
    // (`⏸ manual mode on · ← 11 agents · …`) with no `● main` row. The footer line stands in for
    // it; blank rows between are skipped; rows still need a type AND an activity (ROW_RE below).
    // B585 review (8): only Claude Code's footer UNDER the prompt box (rowsBelowComposer) - a reply
    // quoting "← 3 agents" above it, or a screen with no prompt box, is no footer
    if (!findComposerBlock(lines)) return null;
    const below = rowsBelowComposer(lines);
    const offset = lines.length - below.length;
    let footer = -1;
    for (let i = below.length - 1; i >= 0; i--) if (FOOTER_ATTACH_RE.test(below[i] ?? "")) { footer = offset + i; break; }
    if (footer === -1) return null;
    mainIdx = footer;
    while (mainIdx + 1 < lines.length && !(lines[mainIdx + 1] ?? "").trim()) mainIdx++;
  }
  const attachable = lines.some((l) => FOOTER_ATTACH_RE.test(l));
  const doneOnly = lines.some((l) => FOOTER_DONE_ONLY_RE.test(l));
  const backgroundDialog = looksLikeBackgroundDialog(lines);
  const rows: PtyAgentRow[] = [];
  let caret: number | undefined = MAIN_RE.test(lines[mainIdx] ?? "") && CARET_RE.test(lines[mainIdx] ?? "") ? 0 : undefined;
  for (let i = mainIdx + 1; i < lines.length; i++) {
    const raw = lines[i] ?? "";
    if (!raw.trim()) break; // the strip is one contiguous block
    const m = raw.match(ROW_RE);
    if (!m) break;
    if (CARET_RE.test(raw)) caret = rows.length + 1;
    const type = m[2]!;
    const activity = (m[3] ?? "").trim();
    // A bare `● main`-like line or prose with a leading bullet is not an agent row: an agent row
    // always names a type AND says what it is doing.
    if (!activity) break;
    rows.push({
      type,
      activity,
      elapsed: (m[4] ?? "").replace(/\s+/g, " ").trim(),
      ...(m[5] ? { tokens: m[5] } : {}),
      focused: m[1] === "●",
    });
  }
  if (rows.length === 0) return null;
  return { rows, attachable, doneOnly, backgroundDialog, ...(caret !== undefined ? { caret } : {}) };
}

/**
 * The keystroke that opens CC's agents view — the footer's own instruction (`← for agents`).
 * Sent through `pty_send_keys`, never through `writeSession`: that path wraps text in a bracketed
 * paste and appends CR, so an escape sequence arrives as literal text (s825 finding, fix C3).
 */
export const AGENTS_VIEW_KEY = "\x1b[D"; // CSI cursor-left

/**
 * s846 — MEASURED on Claude Code 2.1.276 (the owner's own session, 2026-09-18 11:12-11:31): the
 * launcher sent `←` (reason `subagent-view-open`, auto-write log 11:12:57) and CC opened its agents
 * FLEET view (`● main` + every background session, each clickable). The owner's next message,
 * typed into the pane, went into THAT view's composer and started a NEW background session under a
 * NEW session id (`"sessionKind":"bg"` in its transcript). The pane kept tailing the old session's
 * transcript, which never grew again, so it showed nothing for the whole turn, marked every bubble
 * "unknown - not confirmed" and lost the image thumbnails. The gate above could not see this: the
 * footer said `← agents`, the strip was live.
 *
 * Until the fleet view is measured and driven on purpose, the key is NOT sent. The button keeps its
 * other half - the terminal opens, and the reason is shown - because whatever CC draws is still the
 * thing the operator needs to see.
 */
export const AGENTS_VIEW_DRIVE_DISABLED =
  "Not sent: on Claude Code 2.1.276 ← opens the agents fleet view, and the next message typed there starts a NEW background session this pane cannot follow (measured 2026-09-18). Press ← in the terminal yourself if you want that view.";

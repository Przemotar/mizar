// s836 point 15 — the pane used to print a bare "[session ended]". When a Claude Code child dies
// during boot (folder-trust dialog answered "No, exit", a rejected flag, a missing binary) there is
// no transcript at all, so that line was the ENTIRE evidence available to the operator. The backend
// now reports the child's exit code and the last lines of its own output; this turns them into the
// sentence the pane shows.

import { PRODUCT } from "@/lib/product";

/** The last line worth quoting: the child's final non-empty output row. */
export function lastMeaningfulLine(tail: string[]): string | null {
  for (let i = tail.length - 1; i >= 0; i--) {
    const t = (tail[i] ?? "").trim();
    if (t) return t;
  }
  return null;
}

/** B49: Claude Code 2.1.287 refuses `--resume` of a session it runs in its own background
 *  (agent view) and exits 1. The sentence wraps over several rows, so it is read from them joined. */
const BACKGROUND_REFUSAL = /That session is running in the background \(([0-9a-f-]+)\)/i;

/** B513: the longest last line the end row quotes (the backend's rows are at most 240 wide). */
const QUOTE_MAX = 240;

export function formatSessionEnd(
  exitCode: number | null,
  tail: string[],
  how: { signal?: string | null; hostGone?: boolean } = {},
): string {
  const bg = tail.join(" ").replace(/\s+/g, " ").match(BACKGROUND_REFUSAL);
  if (bg) {
    return (
      `[session ended] Claude Code runs this session in its background (job ${bg[1]}), so it could not be resumed here. ` +
      `Resume it again: ${PRODUCT} now opens such a session with \`claude attach\`, and its running work goes on.`
    );
  }
  const last = lastMeaningfulLine(tail);
  if (exitCode === null && !last && !how.hostGone) return "[session ended]";
  // B417 review: a signal or a gone session host is said as such, never as "exit 1".
  const code = how.hostGone
    ? "[session ended] its session host is gone"
    : how.signal
      ? `[session ended] ${how.signal}`
      : exitCode === null
        ? "[session ended] (exit code unknown)"
        : `[session ended] exit ${exitCode}`;
  // B513: a quote is one row of the screen; anything longer is not a reason, it is a screen.
  const quote = last && last.length > QUOTE_MAX ? `${last.slice(0, QUOTE_MAX)}…` : last;
  return quote ? `${code}: ${quote}` : code;
}


// B417 (owner's pick 2026-11-01, the small variant): he continues a Mizar session from his phone.
// MEASURED on Claude Code 2.1.316 (Windows ConPTY, pywinpty): the program that takes the session over
// ends the pane's claude with `taskkill /T /F` - exit code 1 and no resume line - and resumes it in
// Claude Code's background. `/exit` ends with code 0 and prints "Resume this session with: claude
// --resume <sid>"; the host closing its own pty ends with code 2. So on Windows, exit 1 without that
// line, on a session that has a transcript (nothing can continue one without it), with no signal, no
// gone session host and no failure on its last rows, is the session going on elsewhere - not a crash.

/** Claude Code's own line on a normal exit, at the start of a row (a reply that merely mentions
 *  `claude --resume` does not count). */
const RESUME_LINE = /^\s*Resume this session with:/;

/** A child that failed says so on its last rows (a stack, a refused flag, a missing file). */
const ERROR_ROW = /\b(?:error|exception|panic|fatal|traceback|enoent|eacces|eperm)\b|^at\s+\S.*:\d+:\d+\)?$|unknown option/i;

/** How many of the last non-empty rows may carry a failure's own words. A killed TUI's last rows are
 *  its prompt box and status row; the conversation above may quote an error and must not count. */
const ERROR_ROWS_READ = 3;

/** B417 review: failures whose own words sit further up than the last rows, read anywhere in the
 *  tail: Bun's crash report ("oh no: Bun has crashed", "panic(main thread): ...", then a bun.report
 *  link and its instructions below), and a resume of a session with no transcript ("No conversation
 *  found with session ID: ..."), which would otherwise loop through Resume. */
const CRASH_ANYWHERE = /Bun has crashed|bun\.report\/|^\s*panic\(|No conversation found with session ID/i;

/** B518 (MEASURED on Claude Code 2.1.326): a client attached to a background session is let go when
 *  another one attaches (his phone, `claude agents`): its last line is this, and it exits with code 0.
 *  The session keeps running. */
const OPENED_ELSEWHERE_RE = /Session opened in another window/;

/** B518: did the pane's `claude attach` let go because the session was opened elsewhere? */
export function openedElsewhere(end: PtyEnd): boolean {
  return end.tail.some((l) => OPENED_ELSEWHERE_RE.test(l ?? ""));
}

/** B610: the row in the conversation when another window took the background session: it goes on
 *  here live (the header's chip holds Take back). */
export const SHARED_NOTE = "[session shared] Another window opened this session (your phone, claude agents or another app). It goes on here live; a message you send here takes it back.";

/** B747 (the user 2026-12-01: six '[session shared]' rows while another app held the
 *  session): the row is said once per shared spell - not again while the pane is already shared. */
export function sharedNoteDue(sharedSince: number | undefined): boolean {
  return sharedSince === undefined;
}

export type SessionEndKind = "outside" | "other";

/** How the child ended, as the PTY "end" event reports it. */
export interface PtyEnd {
  exitCode: number | null;
  /** Unix: the signal that ended it (portable-pty then reports exit code 1, whatever the signal). */
  signal?: string | null;
  /** The session host died (its pipe closed without an exit): not Claude Code's exit at all. */
  hostGone?: boolean;
  tail: string[];
}

/**
 * B417: did the session end because another program took it over (`outside`), or for any other
 * reason (`other`: today's "[session ended] exit N" row, unchanged)?
 * `hadTranscript`: the session has a transcript (a record came, or a resume read one from disk).
 * `windows`: the takeover was measured on Windows only; until a Mac measurement (B417) no other
 * platform reads "outside" - a macOS crash by signal also arrives as exit code 1.
 */
export function sessionEndKind(end: PtyEnd, opts: { hadTranscript: boolean; windows: boolean }): SessionEndKind {
  if (!opts.windows || !opts.hadTranscript) return "other";
  if (end.exitCode !== 1 || end.signal || end.hostGone) return "other";
  const tail = end.tail.map((l) => l ?? "");
  if (tail.some((l) => RESUME_LINE.test(l) || CRASH_ANYWHERE.test(l))) return "other";
  if (BACKGROUND_REFUSAL.test(tail.join(" ").replace(/\s+/g, " "))) return "other";
  const last = tail.map((l) => l.trim()).filter(Boolean).slice(-ERROR_ROWS_READ);
  if (last.some((l) => ERROR_ROW.test(l))) return "other";
  return "outside";
}

/** B417: the pane's row for a session that went on elsewhere (its card says the same and offers Resume). */
export const ENDED_OUTSIDE_TITLE = `Session ended outside ${PRODUCT}`;
export const ENDED_OUTSIDE_NOTE = `[session ended] ${ENDED_OUTSIDE_TITLE}: another program took it over (exit 1, no resume line). Resume continues it here.`;

// B733 (measured on Claude Code 2.1.332, B722's probe): `/desktop` hands the session to the Claude
// Desktop app and ends it here, its last lines "Opening this session in Claude Desktop" and "Resume
// this session with: claude --resume <id>". The pane says where it went and offers Resume (the
// ended-outside card), instead of a bare exit.
const HANDED_TO_DESKTOP_RE = /Opening this session in Claude Desktop/i;

/** Where Claude Code handed the session on its way out ("in Claude Desktop"), or null. Pure. */
export function handedOffTo(tail: string[]): string | null {
  return tail.some((l) => HANDED_TO_DESKTOP_RE.test(l)) ? "in Claude Desktop" : null;
}

/** The pane's line when the session went to Claude Desktop. */
export const HANDED_TO_DESKTOP_NOTE = "[session moved] Claude Code opened this session in the Claude Desktop app and ended it here. It goes on there; Resume continues it here.";

/** The note under a typed `/desktop`, before Claude Code runs it. */
export const DESKTOP_COMMAND_NOTE = "/desktop - Claude Code hands this session to the Claude Desktop app and ends it in this pane; Resume here takes it back.";

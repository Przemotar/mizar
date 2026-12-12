// R04 / B250 M1: the launcher's own "Claude Code has not started this session after 30 s" notice
// (sessions.rs `not_ready_warning`), and when the pane leaves it out.
//
// The QA run (B250, Claude Code 2.1.303) showed it ABOVE our own folder-trust card, telling the
// operator to answer in the raw terminal what the card right below asks him; and on a new project
// MCP server screen it blamed "sign-in, theme or folder trust". A start-up card on screen is the
// answer to "what is it waiting on", so the notice stays out of the pane while one is up; when it
// shows, it names every start-up screen and points at the card first.
import { STARTUP_DIALOG_SOURCES, type AuqMenu } from "@/lib/pty-auq";
import type { RenderedMessage } from "@/lib/claude-session";

// B847: Claude Code's first-run setup (theme, sign-in, security notes) is said 3 s
// after spawn, not 30 s, so the head names no time; a message sent meanwhile waits in the tray.
const NOT_READY_HEAD = "⚠ Claude Code has not started this session yet.";

export const NOT_READY_NOTICE =
  `${NOT_READY_HEAD} It is waiting on a start-up screen (its first-run setup: theme, sign-in, security ` +
  "notes; folder trust; or a new MCP server in this project). If a question card shows below, answer it " +
  "there; otherwise open Terminal from this pane's ⋯ menu and answer it there. A message you send " +
  "meanwhile waits and goes once the session has started. If it asks you to sign in, run " +
  "`claude auth login` in a terminal first.";

/** Is this card one of Claude Code's start-up dialogs (trust, new MCP server, resume)? */
export function isStartupDialog(menu: AuqMenu | null | undefined): boolean {
  return Boolean(menu?.source && STARTUP_DIALOG_SOURCES.has(menu.source));
}

export function isNotReadyNotice(m: RenderedMessage): boolean {
  return (
    m.role === "system" &&
    m.contentBlocks.some((b) => b.type === "system" && typeof b.text === "string" && b.text.startsWith(NOT_READY_HEAD))
  );
}

/**
 * The conversation without the not-started notice while it no longer says anything true: a start-up
 * card is on screen (it is the answer), a start-up card was on screen AFTER the notice came in and
 * has been answered (`startupCardSeen`, `useStartupCardSeen`), or Claude Code answered after the
 * notice (it started). Only an ASSISTANT message counts: his own message after it is the composer's
 * instant bubble (`user-local-*`), which proves nothing started.
 *
 * B313 (Mac QA run, CC 2.1.309): the MCP card was answered after the 30 s; the backend's one-shot
 * notice was already in the conversation, came back the moment the card left and stayed for good
 * above a session at its prompt that ran a turn. Left in only while nothing has answered it.
 */
export function withoutNotReadyNotice(
  messages: RenderedMessage[],
  menu: AuqMenu | null | undefined,
  startupCardSeen = false,
): RenderedMessage[] {
  const at = messages.findIndex(isNotReadyNotice);
  if (at < 0) return messages;
  const startedSince = messages.slice(at + 1).some((m) => m.role === "assistant");
  if (!isStartupDialog(menu) && !startupCardSeen && !startedSince) return messages;
  return messages.filter((m) => !isNotReadyNotice(m));
}

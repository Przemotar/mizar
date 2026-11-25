// s832 — "open in window" for the raw PTY debug terminal (the `▦` panel).
//
// Why a window at all (s832 T1744, user verdict A): the in-pane panel was bounded and narrower
// than the 200-column PTY, and the interactive prompt row lives at the BOTTOM of a 50-row buffer —
// the escape hatch for an unhandled prompt was literally out of view. There is no in-pane mode any
// more: this opener is the ONLY way the raw terminal is shown.
//
// T1793 (s847): the mechanism (the `detached_` label rule, the query-param URL rule, open-or-focus)
// is `detached-window.ts`. Only this window's data stays here.

import { openDetachedWindow, detachedWindowLabel, detachedWindowUrl } from "./detached-window";

/** Window label for one session's raw terminal — stable, so a second click focuses. */
export function ptyDebugWindowLabel(sessionId: string): string {
  return detachedWindowLabel("ptydebug", sessionId);
}

/** The in-app URL the detached window loads. `App.tsx` branches on `?ptydebug=`. */
export function ptyDebugWindowUrl(sessionId: string): string {
  return detachedWindowUrl({ ptydebug: sessionId });
}

/**
 * Open (or focus) the raw terminal's own window. Resolves to the label used.
 *
 * The new window subscribes to the same `session:<uuid>` stream, so it carries history from the
 * moment it opened; its header says so. The initial size below is a placeholder — the window
 * measures its own 200x50 terminal after `open()` and resizes itself to fit it exactly.
 */
export async function openPtyDebugWindow(sessionId: string): Promise<string> {
  return openDetachedWindow({
    kind: "ptydebug",
    id: sessionId,
    params: { ptydebug: sessionId },
    title: `Raw terminal — ${sessionId.slice(0, 8)}`,
    width: 1100,
    height: 700,
  });
}

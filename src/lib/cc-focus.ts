// B537 (owner 2026-11-18: "While you were away" two minutes after his message, at the machine).
//
// Claude Code learns whether he looks at it from its terminal's focus reports (it asks for them with
// `ESC[?1004h`): `ESC[I` focus in, `ESC[O` focus out; any key also counts as focus in. It writes its
// recap 3 minutes after a turn ends only while the terminal reads "blurred" (2.1.327: the
// away-summary scheduler fires only on a blurred snapshot, and a focus-in cancels it). The pane's
// hidden xterm.js sent the reports of ITS OWN off-screen textarea - nothing to do with him - and a
// re-attach after a restart left the session blurred with nobody saying otherwise.
//
// Now the pane reports what is true: focused while the app window has focus and this pane is on
// screen (not minimized, not behind another pane's solo view, the window not hidden); blurred
// otherwise. Sent on every change and whenever the session's process (re)attaches. MEASURED
// (src-tauri/examples/conpty_focus_probe.rs, 2026-11-18): both reports reach the child behind the
// ConPTY unchanged, with and without `ESC[?9001h`. A background session gets them through
// `claude attach`, which carries his keys the same way (assumed: its relay is raw input).

import { useEffect, useRef } from "react";
import { writeSessionProtocol } from "@/lib/ipc/sessions";
import { writeInfoToAppLog } from "@/lib/crash-log";
import { useUiPrefsStore } from "@/stores/uiPrefsStore";

export const FOCUS_IN = "\x1b[I";
export const FOCUS_OUT = "\x1b[O";

/** A focus report xterm.js produced on its own (its textarea's focus, not his): never forwarded. */
export function isFocusReport(data: string): boolean {
  return data === FOCUS_IN || data === FOCUS_OUT;
}

export interface PaneWatch {
  windowFocused: boolean;
  appHidden: boolean;
  minimized: boolean;
  /** The pane filling the grid, if any. */
  soloTabId: string | null;
  tabId: string;
}

/** B747 (the user 2026-12-01): the session a focus report goes to - none while another window holds
 *  it (the pane's terminal is gone: each write failed, re-ended the pane and said '[session shared]'
 *  again, 10 times in an afternoon of window switches) or once the pane has ended. */
export function focusReportTarget(t: { status: string; sharedSince?: number; session?: { session_id: string } | null }): string | null {
  if (t.sharedSince !== undefined || t.status === "ended") return null;
  return t.session?.session_id ?? null;
}

/** He can see this pane: the window has focus and is not hidden, the pane is on screen. */
export function paneWatched(w: PaneWatch): boolean {
  return w.windowFocused && !w.appHidden && !w.minimized && (w.soloTabId === null || w.soloTabId === w.tabId);
}

/** B546 (owner 2026-11-19: "shouldn't it show after some time of absence from the window?"; "so the
 *  user knows what is going on when he comes back after 40 minutes"; the maintainer's pick 15 min, a Settings
 *  choice): "blurred" is reported only after this long away from the pane; a glance elsewhere (a
 *  browser, a screenshot, the phone) keeps Claude Code on "focused", so no recap is written for it.
 *  `awayMs` < 0 = never blurred (no recaps). */
export function focusPlan(watched: boolean, awaySince: number | null, now: number, awayMs: number): { send: "in" | "out"; outInMs: number | null } {
  if (watched || awaySince === null || awayMs < 0) return { send: "in", outInMs: null };
  const left = awayMs - (now - awaySince);
  return left <= 0 ? { send: "out", outInMs: null } : { send: "in", outInMs: left };
}

/** Tell Claude Code behind `sessionId` whether he can see it - on every change, and again when the
 *  process behind the pane (re)attaches (`attachedAt` changes); "blurred" only after AWAY_REPORT_MS. */
export function useCcFocusReport(sessionId: string | null | undefined, watched: boolean, attachedAt: string | null | undefined): void {
  const awayMin = useUiPrefsStore((s) => s.recapAwayMin);
  const awaySince = useRef<number | null>(null);
  const toldOut = useRef(false);
  if (watched) awaySince.current = null;
  else if (awaySince.current === null) awaySince.current = Date.now();
  useEffect(() => {
    if (!sessionId) return;
    const send = (out: boolean) => {
      // the log names the moments that matter: the blur after a long absence, and the return after it
      if (out !== toldOut.current) writeInfoToAppLog(`B546 focus ${out ? `out (away ${awayMin} min)` : "in (back)"} -> ${sessionId.slice(0, 8)}`);
      toldOut.current = out;
      void writeSessionProtocol(sessionId, out ? FOCUS_OUT : FOCUS_IN).catch(() => {
        // a pane whose process is not up (yet) has nobody to tell; the next attach sends it again
      });
    };
    const plan = focusPlan(watched, awaySince.current, Date.now(), awayMin < 0 ? -1 : awayMin * 60_000);
    send(plan.send === "out");
    if (plan.outInMs === null) return;
    const t = window.setTimeout(() => send(true), plan.outInMs);
    return () => window.clearTimeout(t);
  }, [sessionId, watched, attachedAt, awayMin]);
}
